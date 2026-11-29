const test = require('node:test');
const assert = require('node:assert/strict');
const { runRemovalsOnly, transitionEligibleCycles } = require('../src/run');
const { processLateCancellation } = require('../src/webhook');

function fakeStore(cycles) {
    const updates = [];
    return {
        updates,
        async getCyclesByStatus(status) { return cycles.filter(c => c.status === status); },
        async getLifecycleRows() { return cycles; },
        async updateCycle(cycleId, changes) { updates.push({ cycleId, ...changes }); Object.assign(cycles.find(c => c.cycleId === cycleId), changes); },
        async appendCompletedCycle() {},
        async getEmailLogRows() { return []; },
        async appendEmailLog() {},
        async refreshActiveLC7() {}
    };
}

function fakeMomence(tagIdsByMember) {
    const assigned = [];
    return {
        assigned,
        lc7TagId: 1, p57TagId: 2,
        config: { lc7TagId: 1, p57TagId: 2 },
        async fetchMemberTags(id) { return (tagIdsByMember[id] || []).map(tagId => ({ id: tagId })); },
        async assignTags(memberId, tagIds) { assigned.push({ memberId, tagIds }); },
        async fetchLc7Members() { return []; }
    };
}

test('paused: waiting cycle past eligibility is restored to P57', async () => {
    const cycles = [{ cycleId: 'c1', memberId: 10, status: 'WAITING_7_DAYS', p57EligibleAt: '01-01-2020 00:00:00' }];
    const store = fakeStore(cycles);
    const momence = fakeMomence({ 10: [1] });
    const emailService = { async sendTemplateB() { return { sent: true }; } };
    const log = { p57Assigned: 0, failedCount: 0, emailsSent: 0, emailsFailed: 0 };
    await runRemovalsOnly(store, momence, emailService, {}, log, new Date());
    assert.equal(log.p57Assigned, 1);
    assert.equal(cycles[0].status, 'P57_TAG_ASSIGNED');
});

test('paused: no LC-7 restore for a member still in the waiting period', async () => {
    const future = '01-01-2099 00:00:00';
    const cycles = [{ cycleId: 'c2', memberId: 11, status: 'WAITING_7_DAYS', p57EligibleAt: future }];
    const store = fakeStore(cycles);
    const momence = fakeMomence({ 11: [2] }); // LC-7 missing, P57 present
    const result = await transitionEligibleCycles(store, momence, cycles, new Date(), { allowRestore: false });
    assert.equal(result.lc7Restored, 0);
    assert.equal(momence.assigned.length, 0);
});

test('paused: webhook late cancellation is ignored', async () => {
    const result = await processLateCancellation(
        { payload: { targetMemberId: 5, sessionBookingId: 9 } },
        { config: { paused: true } }
    );
    assert.equal(result.outcome, 'SKIPPED_LOCATION_PAUSED');
});
