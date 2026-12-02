import type Database from 'better-sqlite3';
import { countActiveCommitments, getSetting } from '../db/queries.js';
import { ServiceError } from './errors.js';

export function activeCommitmentCount(db: Database.Database): number {
  return countActiveCommitments(db);
}

export function activeCommitmentCap(db: Database.Database): number {
  const raw = Number(getSetting(db, 'active_commitment_cap', '5'));
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 5;
}

export function capMessage(count: number, cap: number): string {
  return `Active commitment cap reached (${count}/${cap}). Finish or drop an active commitment first.`;
}

/** Guard before opening a new active commitment. */
export function assertCanOpenCommitment(db: Database.Database): void {
  const count = activeCommitmentCount(db);
  const cap = activeCommitmentCap(db);
  if (count >= cap) throw new ServiceError(capMessage(count, cap), 409);
}

/** Guard after a transaction that may have opened several commitments at once. */
export function assertCommitmentCapSatisfied(db: Database.Database): void {
  const count = activeCommitmentCount(db);
  const cap = activeCommitmentCap(db);
  if (count > cap) throw new ServiceError(capMessage(count, cap), 409);
}

export function floorMaxSnoozes(db: Database.Database): number {
  const raw = Number(getSetting(db, 'floor_max_snoozes', '2'));
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 2;
}
