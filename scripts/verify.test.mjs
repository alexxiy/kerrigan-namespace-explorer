// The checks of js/verify.js: a name's Merkle proof, the shapes of names and addresses, and the
// reads of the anchor contract through several endpoints that must agree.
//
//   node --test scripts/
//
// The endpoints are a stand-in for fetch: nothing here goes to the network.

import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { ANCHOR } from '../js/config.js';
import { bech32, bech32m } from '../js/vendor/bech32.js';
import {
    anchoredRoot, isAddress, isName, isRootValid, pinnedBlock, QuorumError, rootValidity, verifyName, verifyProof,
} from '../js/verify.js';

/**
 * A real answer of the production indexer for alexxiy.kerrigan. Its leaf hashes to smt_root, and
 * that root was the anchor contract's currentRoot() when it was taken (the registry held this one
 * name then, so the proof has no siblings): it holds the explorer to the protocol as deployed, not
 * to what the explorer happens to compute. Taken with:
 *   curl -s -X POST -H 'Content-Type: application/json' -d '{}' \
 *        https://indexer.kerrigan-name.space/v1.0/resolve/alexxiy.kerrigan
 */
const REAL = Object.freeze({
    domain_name: 'alexxiy.kerrigan',
    target_address: 'ks14tw25w4kns7wwshthpjuuecvl6zpklucjvdzwe8flacheuq3llkt3sh9vz6p84ahs87xgns07q2',
    owner_pubkey: 'add4e2de0b81e4624dd7ef04bdd6ce8e42d25cc2c19d232ac1e30a4f895eeb3a',
    price: 0,
    nonce: 1795463602,
    smt_root: '2dc67d6a44b416e9164d7348fe8e52c8997445c73019431be6c62309be50c08d',
    merkle_proof: [],
    proof_depth: 0,
    proof_terminal: 'Occupied',
});

/**
 * The same name in a registry of four, for the siblings: the root and the proof are those of the
 * prover's own independent implementation of the tree (kerrigan-namespace-prover,
 * docs/reference/csmt_reference.py), with name1.krgn, name0.krgn and name12.krgn added beside
 * alexxiy.kerrigan's record, as their keys part from its at the first, second and third bit.
 * Their records (owner key, address, price, nonce):
 *   name1.krgn   20…20  ks1zqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpq7yz9h5  0  1795000000
 *   name0.krgn   21…21  ks1zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zn52kx9  0  1795000001
 *   name12.krgn  22…22  ks1zgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpy2f9mlc  0  1795000002
 */
const TREE = Object.freeze({
    ...REAL,
    smt_root: '09e43ead7c7aa5350840c9acb7cc6fd4847285389240e2b9ade212ef33c6c7bf',
    merkle_proof: [
        '998ed25f02d722c9d2f15568a8c2bd7433fefb4aed076f30861dc03f6c252eeb',
        'faae0371e511c1a05e9dbf52046a8bc89c53d4394e2fb249c3fd842247687594',
        'faa677635569464fd80462403d34c50491bbfd6b227296f27916ffe458304319',
    ],
    proof_depth: 3,
});
const NAME = 'alexxiy.kerrigan';
const ROOT = TREE.smt_root;
const tamper = (changes) => ({ ...TREE, ...changes });
const flip = (hex) => (hex[0] === '0' ? '1' : '0') + hex.slice(1);

describe('verifyProof', () => {
    it('folds the real answer to the root anchored then', async () => {
        assert.equal(await verifyProof(REAL, NAME, REAL.smt_root), true);
    });

    it('folds a proof with siblings to its root', async () => {
        assert.equal(await verifyProof(TREE, NAME, ROOT), true);
    });

    it('takes a price or nonce as a decimal string as well', async () => {
        assert.equal(await verifyProof(tamper({ price: '0', nonce: '1795463602' }), NAME, ROOT), true);
    });

    it('refuses the proof for another name', async () => {
        assert.equal(await verifyProof(tamper({ domain_name: undefined }), 'alexxiy.safe', ROOT), false);
        assert.equal(await verifyProof(tamper({ domain_name: undefined }), 'alexxi.kerrigan', ROOT), false);
    });

    it('refuses an answer about another name than the one asked for', async () => {
        assert.equal(await verifyProof(TREE, 'alexxiy.safe', ROOT), false);
    });

    it('refuses a name in capitals (the explorer asks in lowercase)', async () => {
        assert.equal(await verifyProof(tamper({ domain_name: 'ALEXXIY.kerrigan' }), 'ALEXXIY.kerrigan', ROOT), false);
    });

    it('refuses any changed field of the leaf', async () => {
        // A well-formed address, so that it is the hash that refuses it, not the shape check.
        const otherAddress = bech32m.encode('ks', bech32m.toWords(new Uint8Array(43).fill(7)), 90);
        assert.equal(isAddress(otherAddress), true);
        for (const changes of [
            { owner_pubkey: flip(TREE.owner_pubkey) },
            { target_address: otherAddress },
            { price: 1 },
            { nonce: TREE.nonce + 1 },
        ]) {
            assert.equal(await verifyProof(tamper(changes), NAME, ROOT), false, JSON.stringify(changes));
        }
    });

    it('refuses a changed sibling or root', async () => {
        const siblings = [...TREE.merkle_proof];
        siblings[1] = flip(siblings[1]);
        assert.equal(await verifyProof(tamper({ merkle_proof: siblings }), NAME, ROOT), false);
        assert.equal(await verifyProof(TREE, NAME, flip(ROOT)), false);
    });

    it('refuses siblings in another order', async () => {
        const siblings = [...TREE.merkle_proof].reverse();
        assert.equal(await verifyProof(tamper({ merkle_proof: siblings }), NAME, ROOT), false);
    });

    it('refuses a depth that is not the number of siblings, or beyond 128', async () => {
        assert.equal(await verifyProof(tamper({ proof_depth: 2 }), NAME, ROOT), false);
        assert.equal(await verifyProof(tamper({ proof_depth: 4 }), NAME, ROOT), false);
        const deep = Array(129).fill(TREE.merkle_proof[0]);
        assert.equal(await verifyProof(tamper({ proof_depth: 129, merkle_proof: deep }), NAME, ROOT), false);
    });

    it('refuses a terminal other than Occupied', async () => {
        for (const terminal of ['Empty', 'occupied', undefined]) {
            assert.equal(await verifyProof(tamper({ proof_terminal: terminal }), NAME, ROOT), false);
        }
    });

    it('refuses fields of the wrong shape before hashing them', async () => {
        const bad = [
            { owner_pubkey: TREE.owner_pubkey + 'zz' },
            { owner_pubkey: TREE.owner_pubkey.toUpperCase() },
            { owner_pubkey: TREE.owner_pubkey.slice(2) },
            { target_address: TREE.target_address.toUpperCase() },
            { target_address: TREE.target_address.slice(0, -1) },
            { price: -1 },
            { price: 1.5 },
            { price: '18446744073709551616' },
            { nonce: Number.MAX_SAFE_INTEGER + 1 },
            { merkle_proof: 'not-a-list' },
            { merkle_proof: ['abcd', TREE.merkle_proof[1], TREE.merkle_proof[2]] },
        ];
        for (const changes of bad) {
            assert.equal(await verifyProof(tamper(changes), NAME, ROOT), false, JSON.stringify(changes));
        }
    });

    it('refuses a pubkey that has swallowed the head of the address', async () => {
        // The same bytes with the boundary moved would hash alike: the fixed lengths stop it.
        const hex = (s) => Buffer.from(s, 'utf8').toString('hex');
        for (const k of [1, 5, 20]) {
            const slid = tamper({
                owner_pubkey: TREE.owner_pubkey + hex(TREE.target_address.slice(0, k)),
                target_address: TREE.target_address.slice(k),
            });
            assert.equal(await verifyProof(slid, NAME, ROOT), false);
        }
    });

    it('refuses a missing answer or a malformed root', async () => {
        assert.equal(await verifyProof(null, NAME, ROOT), false);
        assert.equal(await verifyProof(TREE, NAME, ''), false);
        assert.equal(await verifyProof(TREE, NAME, ROOT.toUpperCase()), false);
    });

    it('takes a price up to 2^64 - 1 without losing a digit (and without throwing)', async () => {
        // Both above 2^53 and one apart: as floats they would be the same number.
        assert.equal(await verifyProof(tamper({ price: '18446744073709551615' }), NAME, ROOT), false);
        assert.equal(await verifyProof(tamper({ price: '18446744073709551614' }), NAME, ROOT), false);
    });
});

describe('isName', () => {
    it('takes one label, a dot and a zone', () => {
        for (const name of ['alexxiy.kerrigan', 'a.krgn', 'a.safe', 'kerrigan-labs.secure', '0.private', 'a1-b2.krgn']) {
            assert.equal(isName(name), true, name);
        }
    });

    it('refuses everything else', () => {
        for (const name of ['', 'krgn', '.krgn', 'a.', 'a.com', 'a.b.krgn', '-a.krgn', 'a-.krgn', 'a--b.krgn',
            'A.krgn', 'a.KRGN', 'a_b.kerrigan', 'a b.krgn', 'a'.repeat(60) + '.krgn', null, 42]) {
            assert.equal(isName(name), false, String(name));
        }
    });
});

describe('isAddress', () => {
    it('takes a mainnet Sapling address', () => {
        assert.equal(isAddress(REAL.target_address), true);
    });

    it('refuses capitals, other lengths, other prefixes and a broken checksum', () => {
        const a = REAL.target_address;
        const broken = a.slice(0, -1) + (a.endsWith('r') ? 'q' : 'r');
        // The same payload with bech32's checksum: Kerrigan's addresses carry bech32m's.
        const asBech32 = bech32.encode('ks', bech32m.decode(a, 90).words, 90);
        for (const bad of [a.toUpperCase(), a.slice(0, -1), a + 'q', 'ktestsapling1' + a.slice(3), broken, asBech32, '',
            null]) {
            assert.equal(isAddress(bad), false, String(bad));
        }
    });
});

/** A word as eth_call answers: 32 bytes, hex. */
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

/**
 * Stands in for fetch: `answer(url, method, params)` gives the result of one JSON-RPC call, or
 * throws for an endpoint that fails. Returns the calls made.
 */
function fakeEndpoints(answer) {
    const calls = [];
    mock.method(globalThis, 'fetch', async (url, init) => {
        const { method, params } = JSON.parse(init.body);
        calls.push({ url, method, params });
        const result = await answer(url, method, params);
        return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
    });
    return calls;
}

describe('the anchor contract through the endpoints', () => {
    afterEach(() => mock.restoreAll());

    it('has a sane configuration: distinct endpoints, three of which must agree', () => {
        assert.equal(new Set(ANCHOR.rpcs).size, ANCHOR.rpcs.length);
        assert.equal(ANCHOR.minAgree, 3);
        assert.ok(ANCHOR.minAgree <= ANCHOR.rpcs.length);
        assert.match(ANCHOR.contract, /^0x[0-9a-f]{40}$/);
    });

    it('pins the block at the third highest height reported', async () => {
        const heights = [100, 109, 103, null, 99, 107, 101];
        fakeEndpoints((url) => {
            const h = heights[ANCHOR.rpcs.indexOf(url)];
            if (typeof h !== 'number') {
                throw new Error('down');
            }
            return '0x' + h.toString(16);
        });
        // 109 and 107 may be two endpoints from the future: the third highest is the one at least
        // three reached.
        assert.equal(await pinnedBlock(), 103);
    });

    it('cannot pin a block when fewer endpoints answer than must agree', async () => {
        // One short of the quorum: the first minAgree - 1 answer, every other one is down.
        fakeEndpoints((url) => {
            if (ANCHOR.rpcs.indexOf(url) >= ANCHOR.minAgree - 1) {
                throw new Error('down');
            }
            return '0x10';
        });
        await assert.rejects(pinnedBlock(), (e) => e instanceof QuorumError && e.transient === true);
    });

    it('counts a malformed block number as no answer', async () => {
        fakeEndpoints((url) => (url === ANCHOR.rpcs[0] ? '0x10' : 'banana'));
        await assert.rejects(pinnedBlock(), QuorumError);
    });

    it('reads isRootValid() at the pinned block and stops once enough agree', async () => {
        const calls = fakeEndpoints(() => word(1));
        assert.equal(await isRootValid(ROOT, 0x1234), true);
        assert.equal(calls.length, ANCHOR.minAgree);
        assert.deepEqual(calls[0].params, [{ to: ANCHOR.contract, data: '0x30ef41b4' + ROOT }, '0x1234']);
    });

    it('reads a zero word as a real false, not as a reason to ask on', async () => {
        const calls = fakeEndpoints(() => word(0));
        assert.equal(await isRootValid(ROOT, 7), false);
        assert.equal(calls.length, ANCHOR.minAgree);
    });

    it('passes over an endpoint that disagrees when enough others agree', async () => {
        const answers = [word(1), word(0), word(0)];
        fakeEndpoints((url) => answers[ANCHOR.rpcs.indexOf(url)] ?? word(0));
        assert.equal(await isRootValid(ROOT, 7), false);
    });

    it('does not settle on fewer agreeing answers than must agree', async () => {
        const calls = fakeEndpoints((url) => {
            if (ANCHOR.rpcs.indexOf(url) >= ANCHOR.minAgree - 1) {
                throw new Error('down');
            }
            return word(1);
        });
        await assert.rejects(isRootValid(ROOT, 7), (e) => e instanceof QuorumError && e.transient === true);
        assert.equal(calls.length, ANCHOR.rpcs.length);
    });

    it('refuses endpoints that never agree', async () => {
        const answers = [word(1), word(0)];
        fakeEndpoints((url) => {
            const a = answers[ANCHOR.rpcs.indexOf(url)];
            if (a === undefined) {
                throw new Error('down');
            }
            return a;
        });
        await assert.rejects(isRootValid(ROOT, 7), (e) => e instanceof QuorumError && e.transient === false);
    });

    it('refuses an answer that is not an ABI bool (the address is not the anchor contract)', async () => {
        for (const w of [word(2), '0x' + 'f'.repeat(64), '0x01', word(1) + '00']) {
            fakeEndpoints(() => w);
            await assert.rejects(isRootValid(ROOT, 7), (e) => e instanceof QuorumError && e.transient === false, w);
            mock.restoreAll();
        }
    });

    it('asks as many endpoints at once as must agree, and one more for each that fails', async () => {
        let inFlight = 0;
        let most = 0;
        const calls = fakeEndpoints(async (url) => {
            inFlight++;
            most = Math.max(most, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            if (url === ANCHOR.rpcs[0]) {
                throw new Error('down');
            }
            return word(1);
        });
        assert.equal(await isRootValid(ROOT, 7), true);
        assert.equal(most, ANCHOR.minAgree);
        assert.equal(calls.length, ANCHOR.minAgree + 1);
    });

    it('refuses a malformed root without asking', async () => {
        const calls = fakeEndpoints(() => word(1));
        for (const bad of [ROOT.toUpperCase(), ROOT.slice(1), ROOT + '00', 'zz'.repeat(32), null]) {
            await assert.rejects(isRootValid(bad, 7), TypeError);
            await assert.rejects(rootValidity(bad, 7), TypeError);
        }
        assert.equal(calls.length, 0);
    });

    it('reads verifyRootValidity() as a bool and the height of the root\'s checkpoint', async () => {
        const calls = fakeEndpoints(() => word(1) + word(192375).slice(2));
        assert.deepEqual(await rootValidity(ROOT, 9), { valid: true, height: 192375 });
        assert.equal(calls[0].params[0].data, '0xc7179944' + ROOT);
        mock.restoreAll();
        fakeEndpoints(() => word(0) + word(0).slice(2));
        assert.deepEqual(await rootValidity(ROOT, 9), { valid: false, height: 0 });
    });

    it('refuses a verifyRootValidity() answer that is not (bool, uint32)', async () => {
        for (const w of [word(2) + word(1).slice(2), word(0) + word(5).slice(2), word(1) + word(2n ** 32n).slice(2), word(1),
            word(1) + word(1).slice(2) + '00']) {
            fakeEndpoints(() => w);
            await assert.rejects(rootValidity(ROOT, 9), (e) => e instanceof QuorumError && e.transient === false, w);
            mock.restoreAll();
        }
    });

    it('calls it transient when too few endpoints answer', async () => {
        fakeEndpoints(() => {
            throw new Error('down');
        });
        await assert.rejects(isRootValid(ROOT, 7), (e) => e instanceof QuorumError && e.transient === true);
    });

    it('reads currentRoot() as 64 hex digits', async () => {
        const calls = fakeEndpoints(() => '0x' + ROOT);
        assert.equal(await anchoredRoot(9), ROOT);
        assert.equal(calls[0].params[0].data, '0xfdab463d');
        mock.restoreAll();
        fakeEndpoints(() => '0x1234');
        await assert.rejects(anchoredRoot(9), QuorumError);
    });
});

describe('verifyName', () => {
    afterEach(() => {
        mock.restoreAll();
        mock.timers.reset();
    });

    /**
     * The result of `pending` with the clock run forward (setTimeout is mocked) until it comes, or
     * undefined after two real seconds. The hashing is WebCrypto, which answers from a thread of its
     * own, so a fixed number of turns of the event loop may not be enough to see it through.
     */
    async function settle(pending) {
        let result;
        pending.then((r) => {
            result = r;
        });
        const deadline = performance.now() + 2000;
        while (result === undefined && performance.now() < deadline) {
            await new Promise((resolve) => setImmediate(resolve));
            mock.timers.tick(1000);
        }
        return result;
    }

    /**
     * The chain at EVM block `block`: currentRoot() answers `current`, and verifyRootValidity() of
     * ROOT says valid (with the Kerrigan block 192375) as long as `valid()` says so.
     */
    const answerWith = (block, valid, current = ROOT) => fakeEndpoints((url, method, params) => {
        if (method === 'eth_blockNumber') {
            return '0x' + block.toString(16);
        }
        if (params[0].data === '0xfdab463d') {
            return '0x' + current;
        }
        return valid() ? word(1) + word(192375).slice(2) : word(0) + word(0).slice(2);
    });

    it('says verified when the proof folds to the root the contract holds now', async () => {
        answerWith(500, () => true);
        assert.deepEqual(await verifyName(TREE, NAME), { state: 'verified', root: ROOT, block: 500, height: 192375 });
    });

    it('says earlier, not verified, when the contract stands by the root but holds a newer one', async () => {
        // The name as it was at that checkpoint: an indexer could serve it after the name changed.
        answerWith(500, () => true, flip(ROOT));
        assert.deepEqual(await verifyName(TREE, NAME), { state: 'earlier', root: ROOT, block: 500, height: 192375 });
    });

    it('says mismatch without asking the chain when the proof does not fold', async () => {
        const calls = answerWith(500, () => true);
        assert.equal((await verifyName(tamper({ smt_root: flip(ROOT) }), NAME)).state, 'mismatch');
        assert.equal((await verifyName(tamper({ smt_root: undefined }), NAME)).state, 'mismatch');
        assert.equal(calls.length, 0);
    });

    it('asks again a few seconds later before saying unanchored', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        let asked = 0;
        answerWith(500, () => ++asked > ANCHOR.minAgree);   // false the first time, true the second
        const result = await settle(verifyName(TREE, NAME));
        assert.equal(result?.state, 'verified');
    });

    it('says unanchored when the contract refuses the root both times', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        answerWith(500, () => false);
        const result = await settle(verifyName(TREE, NAME));
        assert.deepEqual(result, { state: 'unanchored', root: ROOT, block: 500 });
    });

    it('says unchecked when the endpoints cannot be read', async () => {
        fakeEndpoints(() => {
            throw new Error('down');
        });
        const result = await verifyName(TREE, NAME);
        assert.equal(result.state, 'unchecked');
        assert.equal(result.root, ROOT);
    });
});
