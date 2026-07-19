import { describe, it, expect } from 'vitest';
import Enumerable from 'linq';
import { LocalDate, OffsetDateTime, ZoneOffset } from '@js-joda/core';
import { SessionService } from '@/services/session-service';
import { ProgressRepository } from '@/services/progress-repository';
import {
  IncreaseAllEvenlyProgressiveOverload,
  KeyedExerciseBlueprint,
  NoProgressiveOverload,
  Rest,
  SessionBlueprint,
  WeightedExerciseBlueprint,
} from '@/models/blueprint-models';
import { PotentialSet, RecordedSet, RecordedWeightedExercise, Session } from '@/models/session-models';
import { Weight } from '@/models/weight';
import type { RootState } from '@/store';
import BigNumber from 'bignumber.js';

function makeState(overrides?: { workoutSession?: Session; orderedSessions?: Session[] }): RootState {
  return {
    settings: { useImperialUnits: false },
    currentSession: { workoutSession: overrides?.workoutSession },
  } as unknown as RootState;
}

function makeService(state: RootState, orderedSessions: Session[] = []) {
  const progressRepository = {
    getOrderedSessions: () => Enumerable.from(orderedSessions),
  } as unknown as ProgressRepository;
  return new SessionService(progressRepository, () => state);
}

async function collect(iter: AsyncIterableIterator<Session>, count: number): Promise<Session[]> {
  const out: Session[] = [];
  for await (const session of iter) {
    out.push(session);
    if (out.length >= count) break;
  }
  return out;
}

function bp(name: string, notes = '') {
  return new SessionBlueprint(name, [], notes);
}

describe('SessionService.getUpcomingSessions', () => {
  it('walks the plan in order and cycles when there is no history', async () => {
    const plan = [bp('Push'), bp('Pull'), bp('Legs')];
    const service = makeService(makeState());

    const upcoming = await collect(service.getUpcomingSessions(plan, {}), 6);

    expect(upcoming.map((s) => s.blueprint.name)).toEqual(['Push', 'Pull', 'Legs', 'Push', 'Pull', 'Legs']);
  });

  it('advances past duplicate-named workouts instead of stalling', async () => {
    // Regression: matching the next workout by name resolved duplicates to the
    // first occurrence, trapping progression on it forever.
    const plan = [bp('Upper'), bp('Lower'), bp('Lower', 'second'), bp('Cardio')];
    const service = makeService(makeState());

    const upcoming = await collect(service.getUpcomingSessions(plan, {}), 8);

    expect(upcoming.map((s) => s.blueprint.name)).toEqual([
      'Upper',
      'Lower',
      'Lower',
      'Cardio',
      'Upper',
      'Lower',
      'Lower',
      'Cardio',
    ]);
    // The second "Lower" must be the distinct blueprint, not a repeat of the first.
    expect(upcoming[2]!.blueprint.notes).toBe('second');
  });

  it('continues from the last completed session', async () => {
    const plan = [bp('Push'), bp('Pull'), bp('Legs')];
    const service = makeService(makeState());
    const completed = service.hydrateSessionFromBlueprint(bp('Pull'), {});

    const upcoming = await collect(makeService(makeState(), [completed]).getUpcomingSessions(plan, {}), 3);

    expect(upcoming.map((s) => s.blueprint.name)).toEqual(['Legs', 'Push', 'Pull']);
  });

  it('restarts the plan when the last session is no longer in the plan', async () => {
    const plan = [bp('Push'), bp('Pull')];
    const stale = makeService(makeState()).hydrateSessionFromBlueprint(bp('Removed'), {});

    const upcoming = await collect(makeService(makeState(), [stale]).getUpcomingSessions(plan, {}), 3);

    expect(upcoming.map((s) => s.blueprint.name)).toEqual(['Push', 'Pull', 'Push']);
  });

  it('repeats a single-workout plan', async () => {
    const plan = [bp('Full Body')];
    const upcoming = await collect(makeService(makeState()).getUpcomingSessions(plan, {}), 3);

    expect(upcoming.map((s) => s.blueprint.name)).toEqual(['Full Body', 'Full Body', 'Full Body']);
  });

  it('yields nothing for an empty plan', async () => {
    const upcoming = await collect(makeService(makeState()).getUpcomingSessions([], {}), 3);
    expect(upcoming).toHaveLength(0);
  });

  it('gives every upcoming session a unique id', async () => {
    const plan = [bp('A'), bp('B')];
    const upcoming = await collect(makeService(makeState()).getUpcomingSessions(plan, {}), 6);
    expect(new Set(upcoming.map((s) => s.id)).size).toBe(upcoming.length);
  });
});

function lb(value: number) {
  return new Weight(value, 'pounds');
}

function weightedBp(prescribedWeights: Weight[] | undefined, sets = 3) {
  return new WeightedExerciseBlueprint(
    'Bench',
    sets,
    { type: 'fixed', reps: 10 },
    new IncreaseAllEvenlyProgressiveOverload(new BigNumber(5)),
    Rest.medium,
    false,
    '',
    '',
    prescribedWeights,
  );
}

/** A fully successful recorded Bench at the given weight, performed on the given date. */
function recordedHistory(exercise: WeightedExerciseBlueprint, weight: Weight, performedOn: LocalDate) {
  const completionDateTime = OffsetDateTime.of(performedOn.atTime(10, 0), ZoneOffset.UTC);
  const recorded = new RecordedWeightedExercise(
    exercise,
    Array.from({ length: exercise.sets }, () => new PotentialSet(new RecordedSet(10, completionDateTime), weight)),
    undefined,
  );
  return { [KeyedExerciseBlueprint.fromExerciseBlueprint(exercise).toString()]: recorded };
}

function firstExercise(session: Session): RecordedWeightedExercise {
  return session.recordedExercises[0] as RecordedWeightedExercise;
}

function prefilledWeights(session: Session) {
  return firstExercise(session).potentialSets.map((s) => s.weight.value.toNumber());
}

describe('SessionService prescribed weight prefill', () => {
  const service = makeService(makeState());

  it('prefills prescribed weights when the exercise has no history', () => {
    const exercise = weightedBp([lb(100), lb(110), lb(120)]);
    const session = service.hydrateSessionFromBlueprint(new SessionBlueprint('Push', [exercise], ''), {});

    expect(prefilledWeights(session)).toEqual([100, 110, 120]);
    expect(firstExercise(session).potentialSets[0]!.weight.unit).toBe('pounds');
  });

  it('covers extra sets with the last prescribed weight', () => {
    const exercise = weightedBp([lb(100)], 3);
    const session = service.hydrateSessionFromBlueprint(new SessionBlueprint('Push', [exercise], ''), {});

    expect(prefilledWeights(session)).toEqual([100, 100, 100]);
  });

  it('prefers prescribed weights over history when the plan is newer', () => {
    const exercise = weightedBp([lb(100), lb(100), lb(100)]);
    const history = recordedHistory(exercise, lb(80), LocalDate.of(2026, 7, 10));
    const session = service.hydrateSessionFromBlueprint(
      new SessionBlueprint('Push', [exercise], ''),
      history,
      LocalDate.of(2026, 7, 15),
    );

    // The plan's weights win outright: no progressive overload on top.
    expect(prefilledWeights(session)).toEqual([100, 100, 100]);
  });

  it('prefers history (plus progressive overload) when the plan is not newer', () => {
    const exercise = weightedBp([lb(100), lb(100), lb(100)]);
    const history = recordedHistory(exercise, lb(80), LocalDate.of(2026, 7, 15));
    const session = service.hydrateSessionFromBlueprint(
      new SessionBlueprint('Push', [exercise], ''),
      history,
      LocalDate.of(2026, 7, 15),
    );

    expect(prefilledWeights(session)).toEqual([85, 85, 85]);
  });

  it('prefers history when no plan edit date is known', () => {
    const exercise = weightedBp([lb(100), lb(100), lb(100)]);
    const history = recordedHistory(exercise, lb(80), LocalDate.of(2026, 7, 15));
    const session = service.hydrateSessionFromBlueprint(new SessionBlueprint('Push', [exercise], ''), history);

    expect(prefilledWeights(session)).toEqual([85, 85, 85]);
  });

  it('keeps the existing behaviour when no weights are prescribed', () => {
    const exercise = weightedBp(undefined);
    const noHistory = service.hydrateSessionFromBlueprint(new SessionBlueprint('Push', [exercise], ''), {});
    expect(prefilledWeights(noHistory)).toEqual([0, 0, 0]);

    const history = recordedHistory(exercise, lb(80), LocalDate.of(2026, 7, 10));
    const withHistory = service.hydrateSessionFromBlueprint(
      new SessionBlueprint('Push', [exercise], ''),
      history,
      LocalDate.of(2026, 7, 15),
    );
    expect(prefilledWeights(withHistory)).toEqual([85, 85, 85]);
  });

  it('does not use prescribed weights for progressive overload sessions after they applied once', () => {
    // After the lifter performs the prescribed session, the next one builds on
    // history again: prescription applied on the 16th, next session overloads it.
    const exercise = weightedBp([lb(100), lb(100), lb(100)], 3);
    const history = recordedHistory(exercise, lb(100), LocalDate.of(2026, 7, 16));
    const session = service.hydrateSessionFromBlueprint(
      new SessionBlueprint('Push', [exercise], ''),
      history,
      LocalDate.of(2026, 7, 15),
    );

    expect(prefilledWeights(session)).toEqual([105, 105, 105]);
  });

  it('reverts to no progressive overload for a NoProgressiveOverload exercise', () => {
    const exercise = new WeightedExerciseBlueprint(
      'Bench',
      2,
      { type: 'fixed', reps: 10 },
      new NoProgressiveOverload(),
      Rest.medium,
      false,
      '',
      '',
      [lb(100), lb(110)],
    );
    const session = service.hydrateSessionFromBlueprint(new SessionBlueprint('Push', [exercise], ''), {});
    expect(prefilledWeights(session)).toEqual([100, 110]);
  });
});
