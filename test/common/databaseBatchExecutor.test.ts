import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { Connection, Org } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { ExecuteService } from '@salesforce/apex-node';
import { expect } from 'chai';
import sinon from 'sinon';
import { DatabaseBatchExecutor, isBatchSuccess, isWaitTimeout } from '../../src/data-migration/index.js';
import type { DatabaseBatchJob } from '../../src/data-migration/types.js';
import { JOB_ID, mockBatchJob, mockExecuteSuccess } from '../mock-utils/dataMigrationMocks.js';

const POLL = { timeout: Duration.seconds(5), frequency: Duration.milliseconds(1) };

describe('database batch executor', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();
  let connection: Connection;

  beforeEach(async () => {
    await $$.stubAuths(testOrg);
    connection = (await Org.create({ aliasOrUsername: testOrg.username })).getConnection();
  });

  afterEach(() => {
    $$.restore();
  });

  describe('execute', () => {
    it('starts batch without scope and returns job id', async () => {
      const stub = $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves(mockExecuteSuccess());

      const jobId = await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'MigrateAccountsBatch' });

      expect(jobId).to.equal(JOB_ID);
      expect(stub.args[0][0].apexCode).to.include('Database.executeBatch(new MigrateAccountsBatch());');
    });

    it('starts batch with scope and namespace', async () => {
      const stub = $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves(mockExecuteSuccess());

      await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'ns.MyBatch', scope: 50 });

      expect(stub.args[0][0].apexCode).to.include('Database.executeBatch(new ns.MyBatch(), 50);');
    });

    it('rejects invalid class names before executing anything', async () => {
      const stub = $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous');

      try {
        await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'Foo()); delete x; //' });
        expect.fail('Expected error');
      } catch (err) {
        expect((err as Error).message).to.include('Invalid batch class name');
      }
      expect(stub.called).to.be.false;
    });

    it('throws compile problem if class cannot be compiled', async () => {
      $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves({
        compiled: false,
        success: false,
        diagnostic: [{ compileProblem: 'Invalid type: DoesNotExist', exceptionMessage: '', exceptionStackTrace: '' }],
      });

      try {
        await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'DoesNotExist' });
        expect.fail('Expected error');
      } catch (err) {
        expect((err as Error).message).to.include('Invalid type: DoesNotExist');
      }
    });

    it('throws exception message if execution fails', async () => {
      $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves({
        compiled: true,
        success: false,
        diagnostic: [
          { compileProblem: '', exceptionMessage: 'System.AsyncException: limit reached', exceptionStackTrace: '' },
        ],
      });

      try {
        await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'MyBatch' });
        expect.fail('Expected error');
      } catch (err) {
        expect((err as Error).message).to.include('System.AsyncException: limit reached');
      }
    });

    it('ignores debug lines without AsyncApexJob id', async () => {
      $$.SANDBOX.stub(ExecuteService.prototype, 'executeAnonymous').resolves({
        compiled: true,
        success: true,
        logs: '10:00:00.0 (1)|USER_DEBUG|[1]|DEBUG|0019b00000KiFENAA3\n',
      });

      try {
        await DatabaseBatchExecutor.newInstance(connection).execute({ batchClass: 'MyBatch' });
        expect.fail('Expected error');
      } catch (err) {
        expect((err as Error).message).to.include('job id could not be read');
      }
    });
  });

  describe('wait for completion', () => {
    it('polls until job is finished and emits progress', async () => {
      $$.SANDBOX.stub(Connection.prototype, 'singleRecordQuery')
        .onFirstCall()
        .resolves(mockBatchJob({ Status: 'Queued', CompletedDate: undefined }))
        .onSecondCall()
        .resolves(mockBatchJob({ Status: 'Processing', JobItemsProcessed: 2, CompletedDate: undefined }))
        .onThirdCall()
        .resolves(mockBatchJob());
      const executor = DatabaseBatchExecutor.newInstance(connection);
      const progress = sinon.spy();
      executor.on('jobProgress', progress);

      const job = await executor.waitForCompletion(JOB_ID, POLL);

      expect(job.Status).to.equal('Completed');
      expect(progress.callCount).to.equal(3);
      expect(progress.args.map((args) => (args[0] as DatabaseBatchJob).Status)).to.deep.equal([
        'Queued',
        'Processing',
        'Completed',
      ]);
    });

    it('throws timeout error with job id', async () => {
      $$.SANDBOX.stub(Connection.prototype, 'singleRecordQuery').resolves(mockBatchJob({ Status: 'Processing' }));

      try {
        await DatabaseBatchExecutor.newInstance(connection).waitForCompletion(JOB_ID, {
          timeout: Duration.milliseconds(20),
          frequency: Duration.milliseconds(1),
        });
        expect.fail('Expected error');
      } catch (err) {
        expect(isWaitTimeout(err)).to.be.true;
        expect((err as Error).message).to.include(JOB_ID);
      }
    });
  });

  describe('batch success', () => {
    it('is only successful if completed without errors', () => {
      expect(isBatchSuccess(mockBatchJob())).to.be.true;
      expect(isBatchSuccess(mockBatchJob({ NumberOfErrors: 1 }))).to.be.false;
      expect(isBatchSuccess(mockBatchJob({ Status: 'Failed' }))).to.be.false;
      expect(isBatchSuccess(mockBatchJob({ Status: 'Aborted' }))).to.be.false;
    });
  });
});
