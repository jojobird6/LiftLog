import { ProgramBlueprint, SessionBlueprint } from '@/models/blueprint-models';
import { serializeProgramBlueprint } from '@/models/plan-file';
import { EncryptionService } from '@/services/encryption-service';
import { showSnackbar } from '@/store/app';
import { fetchUpcomingSessions, savePlan, setActivePlan } from '@/store/program';
import { executePlanSync, setPlanSyncSettings } from '@/store/settings';
import { addPlanSyncEffects } from '@/store/settings/plan-sync-effects';
import { toUrlSafeHexString } from '@/utils/to-url-safe-hex-string';
import { createAddEffectTestBed } from '@/utils/__test__/add-effect-testbed';
import { LocalDate } from '@js-joda/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const encryptionService = new EncryptionService();

function testPlan(name: string, sessions: SessionBlueprint[] = [new SessionBlueprint('Day A', [], '')]) {
  return ProgramBlueprint.fromPOJO({
    name,
    sessions,
    lastEdited: LocalDate.of(2026, 7, 1),
  });
}

function mockFetchReturning(bytes: Uint8Array) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function createTestBed(planSyncSettings: object, program?: object) {
  return createAddEffectTestBed({
    initialState: {
      settings: {
        planSyncSettings: {
          endpoint: 'https://example.com/plan',
          apiKey: '',
          subscribedProgramId: undefined,
          lastSyncedPlanHash: undefined,
          ...planSyncSettings,
        },
      },
      program: program ?? {
        activePlanId: 'active-id',
        savedPrograms: { 'active-id': testPlan('Existing').toPOJO() },
      },
    },
    services: {
      encryptionService,
      tolgee: { t: (s: string) => s },
    },
  });
}

describe('plan-sync-effects', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does nothing when no endpoint is configured', async () => {
    const fetchMock = mockFetchReturning(new Uint8Array());
    const testBed = createTestBed({ endpoint: '' });
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves a newly fetched plan and remembers the subscription', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan'));
    mockFetchReturning(bytes);
    const testBed = createTestBed({});
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    const saved = testBed.getDispatchedAction(savePlan);
    expect(saved.payload.programBlueprint.name).toBe('Coach Plan');
    const settings = testBed.getDispatchedAction(setPlanSyncSettings);
    expect(settings.payload.subscribedProgramId).toBe(saved.payload.programId);
    expect(settings.payload.lastSyncedPlanHash).toBe(toUrlSafeHexString(await encryptionService.sha256(bytes)));
    testBed.getDispatchedAction(fetchUpcomingSessions);
    expect(testBed.getDispatchedAction(showSnackbar).payload.text).toBe('plan.sync.updated.message');
  });

  it('sends the api key when configured', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan'));
    const fetchMock = mockFetchReturning(bytes);
    const testBed = createTestBed({ apiKey: 'secret' });
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    expect(fetchMock).toHaveBeenCalledWith('https://example.com/plan', {
      headers: { 'X-Api-Key': 'secret' },
    });
  });

  it('updates the same program on subsequent syncs', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan v2'));
    mockFetchReturning(bytes);
    const testBed = createTestBed({
      subscribedProgramId: 'subscribed-id',
      lastSyncedPlanHash: 'stale-hash',
    });
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    const saved = testBed.getDispatchedAction(savePlan);
    expect(saved.payload.programId).toBe('subscribed-id');
    testBed.expectNotDispatched(setActivePlan);
  });

  it('is a no-op when the plan is unchanged', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan'));
    mockFetchReturning(bytes);
    const hash = toUrlSafeHexString(await encryptionService.sha256(bytes));
    const testBed = createTestBed({
      subscribedProgramId: 'subscribed-id',
      lastSyncedPlanHash: hash,
    });
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    testBed.expectNotDispatched(savePlan);
    testBed.expectNotDispatched(setPlanSyncSettings);
  });

  it('reports up to date on a forced sync of an unchanged plan', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan'));
    mockFetchReturning(bytes);
    const hash = toUrlSafeHexString(await encryptionService.sha256(bytes));
    const testBed = createTestBed({
      subscribedProgramId: 'subscribed-id',
      lastSyncedPlanHash: hash,
    });
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({ force: true }));

    testBed.expectNotDispatched(savePlan);
    expect(testBed.getDispatchedAction(showSnackbar).payload.text).toBe('plan.sync.up_to_date.message');
  });

  it('activates the synced plan when the active plan is empty', async () => {
    const bytes = serializeProgramBlueprint(testPlan('Coach Plan'));
    mockFetchReturning(bytes);
    const testBed = createTestBed(
      {},
      {
        activePlanId: 'empty-default',
        savedPrograms: { 'empty-default': testPlan('My Plan', []).toPOJO() },
      },
    );
    addPlanSyncEffects(testBed.addEffect);

    await testBed.dispatchHandled(executePlanSync({}));

    const activated = testBed.getDispatchedAction(setActivePlan);
    expect(activated.payload.activePlanId).toBe(testBed.getDispatchedAction(savePlan).payload.programId);
  });

  it('shows an error only for user-initiated syncs when the file is invalid', async () => {
    mockFetchReturning(new TextEncoder().encode('not a plan'));
    const backgroundBed = createTestBed({});
    addPlanSyncEffects(backgroundBed.addEffect);
    await backgroundBed.dispatchHandled(executePlanSync({}));
    backgroundBed.expectNotDispatched(savePlan);
    backgroundBed.expectNotDispatched(showSnackbar);

    const forcedBed = createTestBed({});
    addPlanSyncEffects(forcedBed.addEffect);
    await forcedBed.dispatchHandled(executePlanSync({ force: true }));
    forcedBed.expectNotDispatched(savePlan);
    expect(forcedBed.getDispatchedAction(showSnackbar).payload.text).toBe('plan.sync.error.message');
  });
});
