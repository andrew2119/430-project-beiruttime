import { describe, expect, it } from '../../../../web/node_modules/vitest/dist/index.js';
import registration, { composeRegistration, registrationFromMetadata } from '../../../../web/registrations/L19';
import identity from '../../../../web/registrations/L01';
import business from '../../../../web/registrations/L02';
import manifest from '../../../../contracts/registrations/L19.json';

describe('L19 composition', () => {
  const modules = manifest.operations.map(operation => ({ id: operation.module, operations: [operation.id] }));
  it('uses shipped metadata in the production export and preserves its owners', () => {
    expect(registrationFromMetadata([], []).gateway).toEqual([]);
    expect(registrationFromMetadata([{ id: 'L01.consent' }], []).gateway).toEqual([]);
    expect(registrationFromMetadata([{ id: 'L01.consent', routes: ['routes.py:router'] }], []).gateway).toHaveLength(1);
    expect(registration).toEqual(registrationFromMetadata(modules.map(module => ({ ...module, routes: ['routes.py:router'] })), [identity, business]));
  });
  it('keeps absent fragments inert and destinations disabled', () => {
    expect(composeRegistration([], [])).toEqual(registration);
    expect(manifest.destinations).toEqual([]);
    expect(registration.routes).toEqual([]);
    expect(registration.slots).toEqual([]);
  });
  it('bounds private operations and rejects unknown module claims', () => {
    const composed = composeRegistration(modules, []);
    expect(composed.gateway).toHaveLength(3);
    for (const route of composed.gateway ?? []) {
      expect(route.roles).not.toContain('public');
      expect(route.path).toMatch(/^\/v1\/[a-z-]+(?:\/:id)?$/);
      expect(route.maxResponseBytes).toBe(2097152);
      expect(route.maxBodyBytes).toBe(65536);
    }
    expect(() => composeRegistration([{ id: 'L19.unknown', operations: ['consent.read.v1'] }], [])).toThrow();
    expect(() => composeRegistration([modules[0], modules[0]], [])).toThrow();
  });
  it('preserves the published identity and business registrations', () => {
    expect(composeRegistration(modules, [identity, business]).gateway).toEqual([]);
    expect(manifest.namespace).toMatch(/^[a-z][a-z0-9.-]*\.v[1-9][0-9]*$/);
    for (const labels of Object.values(manifest.states)) {
      expect(labels.en.length).toBeGreaterThan(0);
      expect(labels.ar.length).toBeGreaterThan(0);
    }
  });
  it('retains existing owners and equivalent parameter paths', () => {
    const existing = composeRegistration(modules, []);
    expect(composeRegistration(modules, [existing]).gateway).toEqual([]);
    existing.gateway![2].path = '/v1/private-reviews/:caseId';
    expect(composeRegistration(modules, [existing]).gateway).toEqual([]);
  });
  it('is deterministic under concurrent independent composition', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, async () => composeRegistration(modules, [])));
    for (const result of results) expect(result).toEqual(results[0]);
    expect(composeRegistration([], []).gateway).toEqual([]);
  });
  it('publishes stable success, denied, stale and lost-response envelopes', () => {
    expect(manifest.fixtures.map(row => row.state)).toEqual(manifest.schema.states);
    for (const fixture of manifest.fixtures) {
      for (const field of manifest.schema.required) expect(fixture).toHaveProperty(field);
      expect(fixture.operation_id).toBe('l19-read-001');
      expect(fixture).not.toHaveProperty('evidence_refs');
    }
    expect(manifest.fixtures[2].revision).not.toBe(manifest.fixtures[2].expected_revision);
    expect(manifest.fixtures[3].pending_reason).toBe('response_unknown');
  });
});
