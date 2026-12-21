import { SfCommand, Flags } from '@salesforce/sf-plugins-core';
import { Connection, Messages } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import {
  BatchSourceDeployer,
  DatabaseBatchExecutor,
  isBatchSuccess,
  isWaitTimeout,
} from '../../../data-migration/index.js';
import type { BatchSourceDeployResult, DatabaseBatchJob, DataMigrateResult } from '../../../data-migration/types.js';
import { GarbageDisposalUx } from '../../../garbage-disposal/index.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@j-schreiber/sf-plugin', 'jsc.data.migrate');

export default class JscDataMigrate extends SfCommand<DataMigrateResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    'target-org': Flags.requiredOrg({
      summary: messages.getMessage('flags.target-org.summary'),
      char: 'o',
      required: true,
    }),
    'batch-source': Flags.directory({
      summary: messages.getMessage('flags.batch-source.summary'),
      description: messages.getMessage('flags.batch-source.description'),
      char: 's',
      exists: true,
    }),
    'batch-class': Flags.string({
      summary: messages.getMessage('flags.batch-class.summary'),
      description: messages.getMessage('flags.batch-class.description'),
      char: 'c',
      required: true,
    }),
    scope: Flags.integer({
      summary: messages.getMessage('flags.scope.summary'),
      min: 1,
      max: 2000,
      default: 200,
    }),
    wait: Flags.integer({
      summary: messages.getMessage('flags.wait.summary'),
      char: 'w',
      min: 1,
      default: 60,
    }),
    'clean-batch-files': Flags.boolean({
      summary: messages.getMessage('flags.clean-batch-files.summary'),
      description: messages.getMessage('flags.clean-batch-files.description'),
      dependsOn: ['batch-source'],
    }),
    'no-prompt': Flags.boolean({
      summary: messages.getMessage('flags.no-prompt.summary'),
    }),
    'api-version': Flags.orgApiVersion(),
  };

  public async run(): Promise<DataMigrateResult> {
    const { flags } = await this.parse(JscDataMigrate);
    const connection = flags['target-org'].getConnection(flags['api-version']);
    const batchSource = flags['batch-source'];
    const cleanSource = flags['clean-batch-files'] ? batchSource : undefined;
    const deployer = this.subscribe(BatchSourceDeployer.newInstance(connection));
    const result: DataMigrateResult = { status: 'Skipped', scope: flags.scope };
    process.exitCode = 0;

    this.info(messages.getMessage('infos.plan', [flags['batch-class'], result.scope, connection.getUsername()]));
    if (batchSource) {
      this.info(messages.getMessage('infos.plan-deploy', [batchSource]));
    }
    if (cleanSource) {
      this.table({
        data: deployer.componentsOf(cleanSource),
        title: messages.getMessage('titles.components-to-delete'),
      });
    }
    if (!flags['no-prompt'] && !(await this.confirmMigration(connection))) {
      this.info(messages.getMessage('infos.aborted-by-user'));
      return result;
    }

    if (batchSource) {
      result.deploy = await this.deploySource(deployer, batchSource);
      if (!result.deploy.success) {
        return this.fail(result, messages.getMessage('errors.deploy-failed'));
      }
    }

    const executor = DatabaseBatchExecutor.newInstance(connection);
    result.jobId = await executor.execute({ batchClass: flags['batch-class'], scope: flags.scope });
    this.info(messages.getMessage('infos.job-started', [result.jobId]));
    try {
      result.job = await this.waitForJob(executor, result.jobId, flags.wait);
    } catch (err) {
      if (isWaitTimeout(err)) {
        this.spinner.stop('Timeout');
        return { ...this.fail(result, (err as Error).message), status: 'Timeout' };
      }
      throw err;
    }
    this.printJob(result.job, result.scope);
    if (!isBatchSuccess(result.job)) {
      const { Status, NumberOfErrors, ExtendedStatus } = result.job;
      return this.fail(
        result,
        messages.getMessage('errors.job-failed', [Status, NumberOfErrors, ExtendedStatus ?? ''])
      );
    }
    this.logSuccess(messages.getMessage('infos.job-succeeded'));

    if (cleanSource) {
      this.spinner.start(messages.getMessage('infos.cleaning'));
      result.cleanup = await deployer.clean(cleanSource);
      this.spinner.stop(result.cleanup.success ? 'Succeeded' : 'Failed');
      if (!result.cleanup.success) {
        new GarbageDisposalUx(this).printFailures(result.cleanup.failed, messages.getMessage('titles.cleanup-failed'));
        return this.fail(result, messages.getMessage('errors.cleanup-failed'));
      }
      this.logSuccess(messages.getMessage('infos.cleanup-succeeded', [deployer.componentsOf(cleanSource).length]));
    }
    result.status = 'Success';
    return result;
  }

  //      PRIVATE ZONE

  private async deploySource(deployer: BatchSourceDeployer, sourceDir: string): Promise<BatchSourceDeployResult> {
    this.spinner.start(messages.getMessage('infos.deploying'));
    const deploy = await deployer.deploy(sourceDir);
    this.spinner.stop(deploy.success ? 'Succeeded' : 'Failed');
    if (!deploy.success) {
      new GarbageDisposalUx(this).printFailures(deploy.failed, messages.getMessage('titles.deploy-failed'));
    }
    return deploy;
  }

  private async waitForJob(executor: DatabaseBatchExecutor, jobId: string, minutes: number): Promise<DatabaseBatchJob> {
    this.spinner.start(messages.getMessage('infos.running'));
    executor.on('jobProgress', (job) => {
      this.spinner.status = messages.getMessage('infos.job-status', [
        job.Status,
        job.JobItemsProcessed,
        job.TotalJobItems,
        job.NumberOfErrors,
      ]);
    });
    const job = await executor.waitForCompletion(jobId, { timeout: Duration.minutes(minutes) });
    this.spinner.stop(job.Status);
    return job;
  }

  private printJob(job: DatabaseBatchJob, scope: number): void {
    const details: Record<string, unknown> = {
      Status: job.Status,
      'Apex Class': job.ApexClass?.Name,
      'Batch Size': scope,
      'Batches Processed': job.JobItemsProcessed,
      'Total Batches': job.TotalJobItems,
      'Failed Batches': job.NumberOfErrors,
      'Extended Status': job.ExtendedStatus,
      'Created By': job.CreatedBy?.Username,
      'Created Date': job.CreatedDate,
      'Completed Date': job.CompletedDate,
    };
    this.table({
      data: Object.entries(details).map(([key, value]) => ({ key, value: value ?? '' })),
      title: messages.getMessage('titles.job-result', [job.Id]),
    });
  }

  private fail(result: DataMigrateResult, message: string): DataMigrateResult {
    process.exitCode = 1;
    this.logToStderr(message);
    return { ...result, status: 'Failed' };
  }

  private subscribe(deployer: BatchSourceDeployer): BatchSourceDeployer {
    deployer.on('deployStarted', ({ deployId }) => {
      this.spinner.status = messages.getMessage('infos.deploy-started', [deployId]);
    });
    deployer.on('deployProgress', ({ status, componentsDeployed, componentsTotal }) => {
      this.spinner.status = messages.getMessage('infos.deploy-status', [status, componentsDeployed, componentsTotal]);
    });
    return deployer;
  }

  private async confirmMigration(connection: Connection): Promise<boolean> {
    return this.confirm({ message: messages.getMessage('confirmMigration', [connection.getUsername()]) });
  }
}
