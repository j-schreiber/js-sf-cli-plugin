import path from 'node:path';
import sinon from 'sinon';
import { ComponentSet, MetadataApiDeploy } from '@salesforce/source-deploy-retrieve';
import { ExecuteAnonymousResponse } from '@salesforce/apex-node';
import type { DatabaseBatchJob } from '../../src/data-migration/types.js';

export const JOB_ID = '7079b00000KiFENAA3';

export function mockBatchJob(overrides: Partial<DatabaseBatchJob> = {}): DatabaseBatchJob {
  return {
    Id: JOB_ID,
    Status: 'Completed',
    JobType: 'BatchApex',
    ApexClass: { Name: 'MigrateAccountsBatch' },
    JobItemsProcessed: 4,
    TotalJobItems: 4,
    NumberOfErrors: 0,
    CreatedDate: '2026-12-21T10:00:00.000+0000',
    CompletedDate: '2026-12-21T10:01:00.000+0000',
    CreatedBy: { Username: 'admin@example.com' },
    ...overrides,
  };
}

export function mockExecuteSuccess(jobId = JOB_ID): ExecuteAnonymousResponse {
  return {
    compiled: true,
    success: true,
    logs: `64.0 APEX_CODE,DEBUG\n10:00:00.0 (1)|USER_DEBUG|[2]|DEBUG|${jobId}\n`,
  };
}

export const BATCH_SOURCE_DIR = path.join('test', 'data', 'data-migration', 'batch-source');

/**
 * Each call to `ComponentSet.deploy` returns the next response. Returns the deployed component sets.
 */
export function stubDeploys(sandbox: sinon.SinonSandbox, ...responses: Array<Record<string, unknown>>): ComponentSet[] {
  const calls: ComponentSet[] = [];
  sandbox.stub(ComponentSet.prototype, 'deploy').callsFake(function (this: ComponentSet) {
    const response = { id: `0Af00000000000${calls.length}`, ...responses[calls.length] };
    calls.push(this);
    return Promise.resolve({
      id: response.id,
      onUpdate: (cb: (status: Record<string, unknown>) => void) =>
        cb({ status: 'InProgress', numberComponentsDeployed: 1, numberComponentsTotal: 2 }),
      pollStatus: () => Promise.resolve({ response }),
    } as unknown as MetadataApiDeploy);
  });
  return calls;
}
