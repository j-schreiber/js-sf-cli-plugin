/**
 * Record of an `AsyncApexJob` as it is polled by `DatabaseBatchExecutor`.
 */
export type DatabaseBatchJob = {
  Id: string;
  Status: 'Holding' | 'Queued' | 'Preparing' | 'Processing' | 'Completed' | 'Failed' | 'Aborted';
  JobType: string;
  ApexClass: { Name: string };
  JobItemsProcessed: number;
  TotalJobItems: number;
  NumberOfErrors: number;
  ExtendedStatus?: string;
  CreatedDate: string;
  CompletedDate?: string;
  CreatedBy: { Username: string };
};

export type DatabaseBatchOptions = {
  /** Name of the batch apex class, optionally with namespace (`ns.MyBatch`). */
  batchClass: string;
  /** Batch size. Platform default (200) if not set. */
  scope?: number;
};

/**
 * Events emitted by `DatabaseBatchExecutor`.
 */
export type DatabaseBatchExecutorEvents = {
  /** The job status was polled. */
  jobProgress: [DatabaseBatchJob];
};

export type BatchSourceComponent = {
  metadataType: string;
  fullName: string;
};

/**
 * A component that failed to deploy or delete. Same shape as `GarbageDisposeFailure`,
 * so failures print with `GarbageDisposalUx`.
 */
export type BatchSourceDeployFailure = {
  metadataType?: string;
  fullName: string;
  problem?: string;
};

export type BatchSourceDeployResult = {
  deployId: string;
  success: boolean;
  failed: BatchSourceDeployFailure[];
};

/**
 * Events emitted by `BatchSourceDeployer`. Payloads are data, formatting is up to the subscriber.
 */
export type BatchSourceDeployerEvents = {
  deployStarted: [{ deployId: string }];
  deployProgress: [{ status: string; componentsDeployed: number; componentsTotal: number }];
};

/**
 * - `Success`: batch completed without errors (and source was cleaned, if requested)
 * - `Failed`: deploy, batch or cleanup failed
 * - `Timeout`: batch did not finish in time, it keeps running in the org
 * - `Skipped`: aborted by user
 */
export type DataMigrateStatus = 'Success' | 'Failed' | 'Timeout' | 'Skipped';

export type DataMigrateResult = {
  status: DataMigrateStatus;
  /** Batch size. */
  scope: number;
  deploy?: BatchSourceDeployResult;
  jobId?: string;
  job?: DatabaseBatchJob;
  cleanup?: BatchSourceDeployResult;
};
