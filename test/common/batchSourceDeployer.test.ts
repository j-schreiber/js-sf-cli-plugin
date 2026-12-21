import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { Connection, Org } from '@salesforce/core';
import { expect } from 'chai';
import sinon from 'sinon';
import { ComponentSet, DeploySetOptions, DestructiveChangesType } from '@salesforce/source-deploy-retrieve';
import { BatchSourceDeployer } from '../../src/data-migration/index.js';
import { BATCH_SOURCE_DIR, stubDeploys } from '../mock-utils/dataMigrationMocks.js';

describe('batch source deployer', () => {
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

  it('lists all components of the source directory', () => {
    const components = BatchSourceDeployer.newInstance(connection).componentsOf(BATCH_SOURCE_DIR);

    expect(components).to.have.deep.members([
      { metadataType: 'ApexClass', fullName: 'JscMigrateAccountsBatch' },
      { metadataType: 'ApexClass', fullName: 'JscMigrateAccountsBatchTest' },
    ]);
  });

  it('throws if source directory has no components', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsc-empty-'));

    expect(() => BatchSourceDeployer.newInstance(connection).componentsOf(emptyDir)).to.throw(
      'contains no deployable components'
    );
  });

  it('runs all local tests', async () => {
    stubDeploys($$.SANDBOX, { success: true, status: 'Succeeded' });

    await BatchSourceDeployer.newInstance(connection).deploy(BATCH_SOURCE_DIR);

    const options = (ComponentSet.prototype.deploy as sinon.SinonStub).args[0][0] as DeploySetOptions;
    expect(options.apiOptions).to.deep.equal({ testLevel: 'RunLocalTests' });
  });

  it('maps test failures and coverage warnings of a failed deploy', async () => {
    stubDeploys($$.SANDBOX, {
      success: false,
      status: 'Failed',
      details: {
        runTestResult: {
          numFailures: '1',
          numTestsRun: '1',
          totalTime: '10',
          failures: {
            name: 'JscMigrateAccountsBatchTest',
            methodName: 'migratesAllAccounts',
            message: 'Assert failed',
            stackTrace: 'Class.JscMigrateAccountsBatchTest.migratesAllAccounts: line 10, column 1',
          },
          codeCoverageWarnings: { id: '', namespace: '', message: 'Average test coverage is 0%' },
        },
      },
    });

    const result = await BatchSourceDeployer.newInstance(connection).deploy(BATCH_SOURCE_DIR);

    expect(result.failed).to.deep.equal([
      {
        metadataType: 'ApexClass',
        fullName: 'JscMigrateAccountsBatchTest.migratesAllAccounts',
        problem: 'Assert failed\nClass.JscMigrateAccountsBatchTest.migratesAllAccounts: line 10, column 1',
      },
      { metadataType: 'ApexClass', fullName: '', problem: 'Average test coverage is 0%' },
    ]);
  });

  it('deletes without running tests of the source directory', async () => {
    stubDeploys($$.SANDBOX, { success: true, status: 'Succeeded' });

    await BatchSourceDeployer.newInstance(connection).clean(BATCH_SOURCE_DIR);

    const options = (ComponentSet.prototype.deploy as sinon.SinonStub).args[0][0] as DeploySetOptions;
    expect(options.apiOptions).to.be.undefined;
  });

  it('deploys all source and emits events', async () => {
    const calls = stubDeploys($$.SANDBOX, { success: true, status: 'Succeeded' });
    const deployer = BatchSourceDeployer.newInstance(connection);
    const started = sinon.spy();
    const progress = sinon.spy();
    deployer.on('deployStarted', started);
    deployer.on('deployProgress', progress);

    const result = await deployer.deploy(BATCH_SOURCE_DIR);

    expect(result).to.deep.equal({ deployId: '0Af000000000000', success: true, failed: [] });
    expect(calls[0].getSourceComponents().toArray().length).to.equal(2);
    expect(calls[0].getTypesOfDestructiveChanges()).to.deep.equal([]);
    expect(started.args[0][0]).to.deep.equal({ deployId: '0Af000000000000' });
    expect(progress.calledOnce).to.be.true;
  });

  it('maps component failures of a failed deploy', async () => {
    stubDeploys($$.SANDBOX, {
      success: false,
      status: 'Failed',
      details: {
        componentFailures: { componentType: 'ApexClass', fullName: 'JscMigrateAccountsBatch', problem: 'Bad code' },
      },
    });

    const result = await BatchSourceDeployer.newInstance(connection).deploy(BATCH_SOURCE_DIR);

    expect(result.success).to.be.false;
    expect(result.failed).to.deep.equal([
      { metadataType: 'ApexClass', fullName: 'JscMigrateAccountsBatch', problem: 'Bad code' },
    ]);
  });

  it('falls back to error message if deploy failed without component failures', async () => {
    stubDeploys($$.SANDBOX, { success: false, status: 'Failed', errorMessage: 'Code coverage too low', details: {} });

    const result = await BatchSourceDeployer.newInstance(connection).deploy(BATCH_SOURCE_DIR);

    expect(result.failed).to.deep.equal([{ fullName: '', problem: 'Code coverage too low' }]);
  });

  it('deletes all components of the source directory', async () => {
    const calls = stubDeploys($$.SANDBOX, { success: true, status: 'Succeeded' });

    const result = await BatchSourceDeployer.newInstance(connection).clean(BATCH_SOURCE_DIR);

    expect(result.success).to.be.true;
    const components = calls[0].getSourceComponents().toArray();
    expect(components.map((cmp) => cmp.fullName)).to.have.members([
      'JscMigrateAccountsBatch',
      'JscMigrateAccountsBatchTest',
    ]);
    components.forEach((cmp) => expect(cmp.getDestructiveChangesType()).to.equal(DestructiveChangesType.POST));
  });

  it('uses api version of the connection', async () => {
    const calls = stubDeploys($$.SANDBOX, { success: true, status: 'Succeeded' });

    await BatchSourceDeployer.newInstance(connection).deploy(BATCH_SOURCE_DIR);

    expect(calls[0].apiVersion).to.equal(connection.getApiVersion());
  });
});
