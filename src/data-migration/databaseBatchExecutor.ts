import EventEmitter from 'node:events';
import { ExecuteService } from '@salesforce/apex-node';
import { Connection, Messages, PollingClient, SfError } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import type { DatabaseBatchExecutorEvents, DatabaseBatchJob, DatabaseBatchOptions } from './types.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@j-schreiber/sf-plugin', 'datamigration');

const CLASS_NAME_PATTERN = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
// AsyncApexJob ids always start with 707
const JOB_ID_PATTERN = /DEBUG\|(707[a-zA-Z0-9]{15})/;
const FINISHED_STATUSES = new Set<DatabaseBatchJob['Status']>(['Completed', 'Failed', 'Aborted']);
const TIMEOUT_ERROR_NAME = 'DatabaseBatchWaitTimeout';

const JOB_SOQL = `SELECT Id, Status, JobType, ApexClass.Name, JobItemsProcessed, TotalJobItems, NumberOfErrors,
ExtendedStatus, CreatedDate, CompletedDate, CreatedBy.Username FROM AsyncApexJob WHERE Id = '%s'`;

export type WaitOptions = {
  timeout: Duration;
  /** Poll interval, defaults to 5 seconds. */
  frequency?: Duration;
};

/**
 * Starts a batch apex job with `Database.executeBatch` (anonymous apex, there
 * is no API endpoint for it) and polls the job until it is finished.
 */
export default class DatabaseBatchExecutor extends EventEmitter<DatabaseBatchExecutorEvents> {
  public constructor(private readonly connection: Connection) {
    super();
  }

  public static newInstance(connection: Connection): DatabaseBatchExecutor {
    return new DatabaseBatchExecutor(connection);
  }

  /**
   * Starts the batch job.
   *
   * @returns Id of the AsyncApexJob
   */
  public async execute(options: DatabaseBatchOptions): Promise<string> {
    if (!CLASS_NAME_PATTERN.test(options.batchClass)) {
      throw new SfError(messages.getMessage('errors.invalid-class-name', [options.batchClass]));
    }
    const scopeArg = options.scope === undefined ? '' : `, ${options.scope}`;
    const apexCode = `Id jobId = Database.executeBatch(new ${options.batchClass}()${scopeArg});\nSystem.debug(jobId);`;
    const result = await new ExecuteService(this.connection).executeAnonymous({ apexCode });
    if (!result.compiled) {
      throw new SfError(
        messages.getMessage('errors.compile-failed', [options.batchClass, result.diagnostic?.[0]?.compileProblem])
      );
    }
    if (!result.success) {
      throw new SfError(messages.getMessage('errors.execution-failed', [result.diagnostic?.[0]?.exceptionMessage]));
    }
    const match = JOB_ID_PATTERN.exec(result.logs ?? '');
    if (!match) {
      throw new SfError(messages.getMessage('errors.job-id-not-found'));
    }
    return match[1];
  }

  /**
   * Polls the job until it is finished (completed, failed or aborted).
   *
   * @returns The finished job
   */
  public async waitForCompletion(jobId: string, options: WaitOptions): Promise<DatabaseBatchJob> {
    const client = await PollingClient.create({
      frequency: options.frequency ?? Duration.seconds(5),
      timeout: options.timeout,
      timeoutErrorName: TIMEOUT_ERROR_NAME,
      poll: async () => {
        const job = await this.connection.singleRecordQuery<DatabaseBatchJob>(JOB_SOQL.replace('%s', jobId));
        this.emit('jobProgress', job);
        return { completed: FINISHED_STATUSES.has(job.Status), payload: job };
      },
    });
    try {
      return await client.subscribe<DatabaseBatchJob>();
    } catch (err) {
      if (err instanceof SfError && err.name === TIMEOUT_ERROR_NAME) {
        throw new SfError(messages.getMessage('errors.wait-timeout', [jobId]), TIMEOUT_ERROR_NAME);
      }
      throw err;
    }
  }
}

/**
 * A batch job is successful, if it completed without a single failed batch.
 */
export function isBatchSuccess(job: DatabaseBatchJob): boolean {
  return job.Status === 'Completed' && job.NumberOfErrors === 0;
}

export function isWaitTimeout(err: unknown): boolean {
  return err instanceof SfError && err.name === TIMEOUT_ERROR_NAME;
}
