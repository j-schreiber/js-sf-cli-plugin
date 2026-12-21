import EventEmitter from 'node:events';
import { Connection, Messages, SfError } from '@salesforce/core';
import {
  ComponentSet,
  DeployMessage,
  DestructiveChangesType,
  MetadataApiDeploy,
  DeploySetOptions,
  MetadataApiDeployStatus,
} from '@salesforce/source-deploy-retrieve';
import type { BatchSourceComponent, BatchSourceDeployerEvents, BatchSourceDeployResult } from './types.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@j-schreiber/sf-plugin', 'datamigration');

/**
 * Deploys the source of a batch job and deletes it again.
 */
export default class BatchSourceDeployer extends EventEmitter<BatchSourceDeployerEvents> {
  public constructor(private readonly connection: Connection) {
    super();
  }

  public static newInstance(connection: Connection): BatchSourceDeployer {
    return new BatchSourceDeployer(connection);
  }

  /**
   * Lists all components of the source directory.
   */
  // eslint-disable-next-line class-methods-use-this -- part of the deployer API, needs no org access
  public componentsOf(sourceDir: string): BatchSourceComponent[] {
    const components = ComponentSet.fromSource(sourceDir)
      .getSourceComponents()
      .toArray()
      .map((cmp) => ({ metadataType: cmp.type.name, fullName: cmp.fullName }));
    if (components.length === 0) {
      throw new SfError(messages.getMessage('errors.empty-source', [sourceDir]));
    }
    return components;
  }

  /**
   * Deploys all source of the directory and runs all local tests.
   */
  public async deploy(sourceDir: string): Promise<BatchSourceDeployResult> {
    return this.run(ComponentSet.fromSource(sourceDir), { testLevel: 'RunLocalTests' });
  }

  /**
   * Deletes all components of the source directory from the org (single destructive deploy).
   */
  public async clean(sourceDir: string): Promise<BatchSourceDeployResult> {
    const destructive = new ComponentSet();
    ComponentSet.fromSource(sourceDir)
      .getSourceComponents()
      .toArray()
      .forEach((cmp) => destructive.add(cmp, DestructiveChangesType.POST));
    return this.run(destructive);
  }

  private async run(
    components: ComponentSet,
    apiOptions?: DeploySetOptions['apiOptions']
  ): Promise<BatchSourceDeployResult> {
    components.apiVersion = this.connection.getApiVersion();
    const deploy: MetadataApiDeploy = await components.deploy({ usernameOrConnection: this.connection, apiOptions });
    this.emit('deployStarted', { deployId: deploy.id! });
    deploy.onUpdate((status: MetadataApiDeployStatus) => {
      this.emit('deployProgress', {
        status: status.status,
        componentsDeployed: status.numberComponentsDeployed,
        componentsTotal: status.numberComponentsTotal,
      });
    });
    const { response } = await deploy.pollStatus();
    const success = response.success === true || (response.success as unknown) === 'true';
    return { deployId: response.id, success, failed: success ? [] : toFailures(response) };
  }
}

function toFailures(response: MetadataApiDeployStatus): BatchSourceDeployResult['failed'] {
  const failures = toArray(response.details?.componentFailures).map((failure: DeployMessage) => ({
    metadataType: failure.componentType,
    fullName: failure.fullName,
    problem: failure.problem,
  }));
  const tests = response.details?.runTestResult;
  toArray(tests?.failures).forEach((failure) =>
    failures.push({
      metadataType: 'ApexClass',
      fullName: `${failure.name}.${failure.methodName}`,
      problem: failure.stackTrace ? `${failure.message}\n${failure.stackTrace}` : failure.message,
    })
  );
  toArray(tests?.codeCoverageWarnings).forEach((warning) =>
    failures.push({ metadataType: 'ApexClass', fullName: '', problem: warning.message })
  );
  if (failures.length > 0) {
    return failures;
  }
  return [{ fullName: '', problem: response.errorMessage ?? messages.getMessage('errors.unknown-deploy-error') }];
}

function toArray<T>(value?: T | T[]): T[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}
