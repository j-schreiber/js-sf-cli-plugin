import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { Connection, SfError } from '@salesforce/core';
import { expect } from 'chai';
import sinon from 'sinon';
import { stubPrompter, stubSfCommandUx, stubSpinner } from '@salesforce/sf-plugins-core';
import { ExecuteService } from '@salesforce/apex-node';
import { ComponentSet, DestructiveChangesType } from '@salesforce/source-deploy-retrieve';
import JscDataMigrate from '../../../../src/commands/jsc/data/migrate.js';
import { DatabaseBatchExecutor } from '../../../../src/data-migration/index.js';
import type { DataMigrateResult } from '../../../../src/data-migration/types.js';
import {
  BATCH_SOURCE_DIR,
  JOB_ID,
  mockBatchJob,
  mockExecuteSuccess,
  stubDeploys,
} from '../../../mock-utils/dataMigrationMocks.js';

const SUCCESS = { success: true, status: 'Succeeded', details: {} };
const FAILURE = {
  success: false,
  status: 'Failed',
  details: { componentFailures: { componentType: 'ApexClass', fullName: 'JscMigrateAccountsBatch', problem: 'Nope' } },
};

describe('jsc data migrate', () => {
  const $$ = new TestContext();
  const testTargetOrg = new MockTestOrgData();
  let uxStubs: ReturnType<typeof stubSfCommandUx>;
  let prompterStubs: ReturnType<typeof stubPrompter>;
  let executeStub: sinon.SinonStub<Parameters<ExecuteService['executeAnonymous']>>;
  let queryStub: sinon.SinonStub;

  beforeEach(async () => {
    uxStubs = stubSfCommandUx($$.SANDBOX);
    prompterStubs = stubPrompter($$.SANDBOX);
    stubSpinner($$.SANDBOX);
    await $$.stubAuths(testTargetOrg);
    prompterStubs.confirm.resolves(true);
    executeStub = $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves(mockExecuteSuccess());
    queryStub = $$.SANDBOX.stub(Connection.prototype, 'singleRecordQuery').resolves(mockBatchJob());
  });

  afterEach(() => {
    $$.restore();
    process.removeAllListeners();
  });

  async function run(...args: string[]): Promise<DataMigrateResult> {
    return JscDataMigrate.run([
      '--target-org',
      testTargetOrg.username,
      '--batch-class',
      'JscMigrateAccountsBatch',
      ...args,
    ]);
  }

  it('runs already deployed batch job after confirmation', async () => {
    const result = await run();

    expect(prompterStubs.confirm.calledBefore(executeStub)).to.be.true;
    expect(executeStub.args[0][0].apexCode).to.include('new JscMigrateAccountsBatch(), 200');
    expect(result).to.deep.include({ status: 'Success', scope: 200, jobId: JOB_ID });
    expect(result.job?.Status).to.equal('Completed');
    expect(result.deploy).to.be.undefined;
    expect(uxStubs.table.calledOnce).to.be.true;
    expect(process.exitCode).to.equal(0);
  });

  it('deploys batch source before the job is started', async () => {
    const deploys = stubDeploys($$.SANDBOX, SUCCESS);

    const result = await run('--batch-source', BATCH_SOURCE_DIR, '--scope', '10');

    expect(deploys.length).to.equal(1);
    expect((ComponentSet.prototype.deploy as sinon.SinonStub).calledBefore(executeStub)).to.be.true;
    expect(executeStub.args[0][0].apexCode).to.include('new JscMigrateAccountsBatch(), 10');
    expect(result.status).to.equal('Success');
    expect(result.deploy?.success).to.be.true;
    expect(result.cleanup).to.be.undefined;
  });

  it('does nothing if user declines', async () => {
    prompterStubs.confirm.resolves(false);
    const deploys = stubDeploys($$.SANDBOX, SUCCESS);

    const result = await run('--batch-source', BATCH_SOURCE_DIR);

    expect(result.status).to.equal('Skipped');
    expect(deploys.length).to.equal(0);
    expect(executeStub.called).to.be.false;
    expect(process.exitCode).to.equal(0);
  });

  it('does not prompt with --no-prompt', async () => {
    const result = await run('--no-prompt');

    expect(prompterStubs.confirm.called).to.be.false;
    expect(result.status).to.equal('Success');
  });

  it('does not start job if deploy fails', async () => {
    stubDeploys($$.SANDBOX, FAILURE);

    const result = await run('--batch-source', BATCH_SOURCE_DIR);

    expect(result.status).to.equal('Failed');
    expect(result.deploy?.failed).to.deep.equal([
      { metadataType: 'ApexClass', fullName: 'JscMigrateAccountsBatch', problem: 'Nope' },
    ]);
    expect(executeStub.called).to.be.false;
    expect(uxStubs.table.calledOnce).to.be.true;
    expect(process.exitCode).to.equal(1);
  });

  it('fails if batch job completed with errors', async () => {
    queryStub.resolves(mockBatchJob({ NumberOfErrors: 2, ExtendedStatus: 'First error: bad value' }));

    const result = await run();

    expect(result.status).to.equal('Failed');
    expect(result.job?.NumberOfErrors).to.equal(2);
    expect(uxStubs.logToStderr.args.flat().join()).to.include('First error: bad value');
    expect(process.exitCode).to.equal(1);
  });

  it('fails with job id if job does not finish in time', async () => {
    const deploys = stubDeploys($$.SANDBOX, SUCCESS, SUCCESS);
    $$.SANDBOX.stub(DatabaseBatchExecutor.prototype, 'waitForCompletion').rejects(
      new SfError(`Timed out waiting for batch job ${JOB_ID}.`, 'DatabaseBatchWaitTimeout')
    );

    const result = await run('--batch-source', BATCH_SOURCE_DIR, '--clean-batch-files');

    expect(result).to.deep.include({ status: 'Timeout', jobId: JOB_ID });
    expect(deploys.length).to.equal(1);
    expect(uxStubs.logToStderr.args.flat().join()).to.include(JOB_ID);
    expect(process.exitCode).to.equal(1);
  });

  it('rejects scope out of range', async () => {
    try {
      await run('--scope', '2001');
      expect.fail('Expected error');
    } catch (err) {
      expect((err as Error).message).to.include('2001');
    }
  });

  describe('clean batch files', () => {
    it('requires batch source', async () => {
      try {
        await run('--clean-batch-files');
        expect.fail('Expected error');
      } catch (err) {
        expect((err as Error).message).to.include('--batch-source');
      }
    });

    it('lists components before prompt and deletes them after successful job', async () => {
      const deploys = stubDeploys($$.SANDBOX, SUCCESS, SUCCESS);

      const result = await run('--batch-source', BATCH_SOURCE_DIR, '--clean-batch-files');

      expect(uxStubs.table.firstCall.calledBefore(prompterStubs.confirm.firstCall)).to.be.true;
      expect(uxStubs.table.args[0][0].data.length).to.equal(2);
      expect(deploys.length).to.equal(2);
      deploys[1]
        .getSourceComponents()
        .toArray()
        .forEach((cmp) => expect(cmp.getDestructiveChangesType()).to.equal(DestructiveChangesType.POST));
      expect(result.status).to.equal('Success');
      expect(result.cleanup?.success).to.be.true;
      expect(process.exitCode).to.equal(0);
    });

    it('keeps batch source if job failed', async () => {
      const deploys = stubDeploys($$.SANDBOX, SUCCESS, SUCCESS);
      queryStub.resolves(mockBatchJob({ Status: 'Aborted' }));

      const result = await run('--batch-source', BATCH_SOURCE_DIR, '--clean-batch-files');

      expect(deploys.length).to.equal(1);
      expect(result.status).to.equal('Failed');
      expect(result.cleanup).to.be.undefined;
    });

    it('fails if cleanup fails', async () => {
      stubDeploys($$.SANDBOX, SUCCESS, FAILURE);

      const result = await run('--batch-source', BATCH_SOURCE_DIR, '--clean-batch-files', '--no-prompt');

      expect(result.status).to.equal('Failed');
      expect(result.job?.Status).to.equal('Completed');
      expect(result.cleanup?.failed.length).to.equal(1);
      expect(uxStubs.table.lastCall.args[0].title).to.equal('Components that could not be deleted');
      expect(process.exitCode).to.equal(1);
    });
  });
});
