# summary

Deploy, run and clean up a batch apex job that migrates data.

# description

Runs a data migration with batch apex in three steps. First, the batch source directory is deployed to the target org (optional). The deploy runs all local tests, you have to supply all classes and their test coverage. Second, the batch job is started with Database.executeBatch and the command waits until the job is finished, showing its progress. Third, all components of the batch source directory are deleted from the org (optional, only after the batch completed without errors). The command asks for confirmation before anything is deployed or executed. If the job does not finish in time, the command fails and the job keeps running in the org.

# flags.target-org.summary

Org to run the data migration on.

# flags.batch-source.summary

Source directory with the batch job, deployed before the job runs.

# flags.batch-source.description

Can contain any source (classes, objects, custom metadata, etc). You have to supply all dependencies and test coverage. The deploy runs all local tests of the org (RunLocalTests).

# flags.batch-class.summary

Developer name of the batch apex class to execute.

# flags.batch-class.description

The class must implement Database.Batchable and have a public constructor without arguments. Use ns.ClassName for classes from a namespaced package.

# flags.scope.summary

Number of records per batch (1-2000).

# flags.wait.summary

Number of minutes to wait for the batch job to finish.

# flags.clean-batch-files.summary

Delete all components of the batch source from the org after the batch completed successfully.

# flags.clean-batch-files.description

All components in the batch source directory are deleted with a destructive deploy, including components that already existed in the org before the migration. Cleanup only runs if the batch job completed without a single failed batch.

# flags.no-prompt.summary

Don't ask for confirmation.

# examples

- Run a batch job that is already deployed

  <%= config.bin %> <%= command.id %> -o Production -c MigrateAccountsBatch

- Deploy the batch job, run it with 50 records per batch and delete it afterwards (CI)

  <%= config.bin %> <%= command.id %> -o Production -s migrations/accounts -c MigrateAccountsBatch --scope 50 --clean-batch-files --no-prompt

# infos.plan

Running batch job %s (batch size %s) on %s.

# infos.plan-deploy

Deploying batch source from %s first (runs all local tests).

# titles.components-to-delete

Components that will be deleted after a successful run

# confirmMigration

Run data migration on %s?

# infos.aborted-by-user

Aborted by user. Nothing was deployed or executed.

# infos.deploying

Deploying batch source

# infos.deploy-started

Started deploy %s.

# infos.deploy-status

Deploy status: %s (%s/%s components).

# errors.deploy-failed

Deploy of batch source failed. The batch job was not started.

# titles.deploy-failed

Components that failed to deploy

# infos.job-started

Started batch job %s.

# infos.running

Running batch job

# infos.job-status

%s: %s/%s batches processed, %s errors

# titles.job-result

Batch job %s

# infos.job-succeeded

Batch job completed successfully.

# errors.job-failed

Batch job finished with status %s and %s errors. %s

# infos.cleaning

Deleting batch source

# titles.cleanup-failed

Components that could not be deleted

# errors.cleanup-failed

Batch job completed, but the batch source could not be deleted. See the table above for details.

# infos.cleanup-succeeded

Deleted %s components of the batch source.
