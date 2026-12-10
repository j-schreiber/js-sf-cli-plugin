import { expect } from 'chai';
import { SfError } from '@salesforce/core';
import { Messages } from '@salesforce/core';
import {
  ALL_CUSTOM_OBJECTS,
  ENTITY_DEFINITION_QUERY,
  ALL_DEPRECATED_PACKAGE_MEMBERS,
} from '../../src/garbage-collection/queries.js';
import { EntityDefinition, Package2Member } from '../../src/types/sfToolingApiTypes.js';
import { loadSupportedMetadataTypes } from '../../src/garbage-collection/entity-handlers/index.js';
import GarbageCollectionTestContext from '../mock-utils/garbageCollectionTestContext.js';
import { parseMockResult } from '../mock-utils/garbageCollectionMocks.js';
import { GarbageCollector } from '../../src/garbage-collection/index.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@j-schreiber/sf-plugin', 'garbagecollection');

describe('garbage collector', () => {
  const $$ = new GarbageCollectionTestContext();

  beforeEach(async () => {
    await $$.init();
  });

  afterEach(() => {
    $$.restore();
  });

  describe('loading', () => {
    it('registry loads all supported and unsupported handlers', async () => {
      // Act
      const supportedTypes = loadSupportedMetadataTypes(await $$.targetOrg.getConnection());

      // Assert
      expect(supportedTypes['ExternalString']).to.not.be.undefined;
      expect(supportedTypes['CustomObject']).to.not.be.undefined;
      expect(supportedTypes['CustomField']).to.not.be.undefined;
      expect(supportedTypes['CustomMetadataRecord']).to.not.be.undefined;
      expect(supportedTypes['CustomTab']).to.not.be.undefined;
    });

    it('has all queries initialised', async () => {
      expect(ALL_DEPRECATED_PACKAGE_MEMBERS).to.contain('FROM Package2Member');
      expect(ENTITY_DEFINITION_QUERY).to.contain('FROM EntityDefinition');
      expect(ALL_CUSTOM_OBJECTS).to.contain("FROM EntityDefinition WHERE KeyPrefix LIKE 'a%");
    });
  });

  describe('filtering', () => {
    it('includes all package members on partial garbage filter', async () => {
      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export({ includeOnly: undefined });

      // Assert
      expect(Object.keys(garbage.deprecatedMembers)).deep.equal([
        'ExternalString',
        'FlowDefinition',
        'Layout',
        'CustomField',
        'CustomObject',
        'CustomMetadataRecord',
      ]);
      expect(garbage.unsupported.length).to.equal(2);
      expect(garbage.unsupported[0]).to.deep.equal({
        keyPrefix: '00B',
        entityName: 'ListView',
        componentCount: 1,
        reason: listViewIgnoreReason,
      });
      expect(garbage.unsupported[1]).to.deep.equal({
        keyPrefix: '00l',
        entityName: 'Folder',
        componentCount: 1,
        reason: messages.getMessage('infos.not-yet-implemented', ['Folder', '00l', 1]),
      });
      expect(garbage.deprecatedMembers.CustomField.componentCount).to.equal(3);
      expect(garbage.deprecatedMembers.CustomMetadataRecord.componentCount).to.equal(7);
      expect(garbage.deprecatedMembers.CustomObject.componentCount).to.equal(2);
      expect(garbage.deprecatedMembers.ExternalString.componentCount).to.equal(2);
      expect(garbage.deprecatedMembers.FlowDefinition.componentCount).to.equal(8);
      expect(garbage.deprecatedMembers.Layout.componentCount).to.equal(2);
      expect(garbage.totalDeprecatedComponentCount).to.equal(24);
    });

    it('has unsupported metadata type in include filter > includes with not-supported reason', async () => {
      // Arrange
      // mocking correct query results is critical - the implementation does not
      // double-check results from the API and always assums, that database queries are correct
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/label-and-list-view.json');
      $$.apiMocks.FILTERED_ENTITY_DEFINITIONS = parseMockResult<EntityDefinition>(
        'label-listview-entity-definitions.json'
      );

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export({ includeOnly: ['ExternalString', 'ListView'] });

      // Assert
      expect(garbage.unsupported).to.deep.equal([
        {
          entityName: 'ListView',
          keyPrefix: '00B',
          reason: listViewIgnoreReason,
          componentCount: 1,
        },
      ]);
      expect(Object.keys(garbage.deprecatedMembers)).to.deep.equal(['ExternalString']);
    });

    it('filters metadata types with case-sensitive input > all matches are case-insensitive', async () => {
      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export({ includeOnly: ['EXTERNALstring', 'lAyOUT', 'CompanyDATA__mdt'] });

      // Assert
      expect(Object.keys(garbage.deprecatedMembers)).to.deep.equal([
        'ExternalString',
        'Layout',
        'CustomMetadataRecord',
      ]);
    });

    it('filters package members if filtered package id can be resolved', async () => {
      // Arrange
      // package members are subscriber package id 0330X0000000000AAA
      // but if package resolves to 0330X0000000001AAA, no results will be shown
      $$.apiMocks.PACKAGE_2 = {
        records: [{ Id: '0Ho000000000000AAA', SubscriberPackageId: '0330X0000000001AAA' }],
        totalSize: 0,
        done: true,
      };
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), await $$.devHub.getConnection());
      const result = await collector.export({ packages: ['0Ho000000000000AAA'] });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(0);
    });

    it('throws if none of the filtered packages can be resolved', async () => {
      // Arrange
      // an unresolved filter must never widen to all packages (dispose would delete everything)
      $$.apiMocks.PACKAGE_2 = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), await $$.devHub.getConnection());

      // Act & Assert
      try {
        await collector.export({ packages: ['0Ho000000000001AAA', 'Not Installed Package'] });
        expect.fail('Expected NoPackageResolved error');
      } catch (err) {
        expect((err as SfError).name).to.equal('NoPackageResolved');
      }
    });

    it('shows warning to user if package id is filtered that does not exist on the dev hub', async () => {
      // Arrange
      // package members on a subscriber org only know their SubscriberPackageId (033), not the 0Ho.
      // The 0Ho id resolves on the devhub, if it owns the package. Unresolved ids are ignored,
      // as long as at least one package of the filter resolves.
      $$.apiMocks.PACKAGE_2 = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      const resolveListener = $$.coreTestContext.SANDBOX.stub();
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), await $$.devHub.getConnection());
      collector.addListener('resolveMemberStatus', resolveListener);

      // Act
      const result = await collector.export({ packages: ['0Ho000000000001AAA', '0330X0000000000AAA'] });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(0);
      expect(resolveListener.args.flat()).to.deep.include({
        message: messages.getMessage('warnings.failed-to-resolved-package-id', [
          '0Ho000000000001AAA',
          $$.devHub.username,
        ]),
        status: 1,
      });
    });

    it('warns and resolves alias as package name if the devhub cannot query Package2', async () => {
      // Arrange
      // sandboxes, non-devhubs or users without packaging permissions fail with
      // "sObject type 'Package2' is not supported"
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const devhubCon = await $$.devHub.getConnection();
      $$.coreTestContext.SANDBOX.stub(devhubCon.tooling, 'query').rejects(
        new Error("sObject type 'Package2' is not supported.")
      );
      const resolveListener = $$.coreTestContext.SANDBOX.stub();
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), devhubCon);
      collector.addListener('resolveMemberStatus', resolveListener);

      // Act
      const result = await collector.export({
        packages: ['My Test Package'],
        packageAliases: { 'My Test Package': '0Ho000000000001AAA' },
      });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(2);
      expect(resolveListener.args.flat()).to.deep.include({
        message: messages.getMessage('warnings.devhub-cannot-query-packages', [
          $$.devHub.username,
          '0Ho000000000001AAA',
          "sObject type 'Package2' is not supported.",
        ]),
        status: 1,
      });
    });

    it('resolves alias as package name if the devhub does not own the package', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2 = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), await $$.devHub.getConnection());

      // Act
      const result = await collector.export({
        packages: ['My Test Package'],
        packageAliases: { 'My Test Package': '0Ho000000000001AAA' },
      });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(2);
    });

    it('prefers the package id of an alias over its name, if the devhub resolves it', async () => {
      // Arrange
      // alias name matches "My Test Package" (0330X0000000000AAA), but its package id resolves elsewhere
      $$.apiMocks.PACKAGE_2 = {
        records: [{ Id: '0Ho000000000000AAA', SubscriberPackageId: '0330X0000000001AAA' }],
        totalSize: 1,
        done: true,
      };
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const collector = new GarbageCollector(await $$.targetOrg.getConnection(), await $$.devHub.getConnection());

      // Act
      const result = await collector.export({
        packages: ['My Test Package'],
        packageAliases: { 'My Test Package': '0Ho000000000000AAA' },
      });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(0);
    });

    it('filters package members by package name without a devhub', async () => {
      // Arrange
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());

      // Act
      // members belong to 0330X0000000000AAA ("My Test Package"), names are case-insensitive
      const matching = await collector.export({ packages: ['my test package'] });
      const other = await collector.export({ packages: ['Other Package'] });

      // Assert
      expect(matching.totalDeprecatedComponentCount).to.equal(2);
      expect(other.totalDeprecatedComponentCount).to.equal(0);
    });

    it('filters package members by namespace and subscriber package id without a devhub', async () => {
      // Arrange
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());

      // Act
      const byNamespace = await collector.export({ packages: ['OTHER_NS'] });
      const bySubscriberId = await collector.export({ packages: ['0330X0000000000AAA'] });

      // Assert
      expect(byNamespace.totalDeprecatedComponentCount).to.equal(0);
      expect(bySubscriberId.totalDeprecatedComponentCount).to.equal(2);
    });

    it('warns and ignores package ids (0Ho) without a devhub', async () => {
      // Arrange
      $$.apiMocks.PACKAGED_FLOWS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      const resolveListener = $$.coreTestContext.SANDBOX.stub();
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      collector.addListener('resolveMemberStatus', resolveListener);

      // Act
      const result = await collector.export({ packages: ['My Test Package', '0Ho000000000001AAA'] });

      // Assert
      expect(result.totalDeprecatedComponentCount).to.equal(2);
      expect(resolveListener.args.flat()).to.deep.include({
        message: messages.getMessage('warnings.no-devhub-for-package-ids', ['0Ho000000000001AAA']),
        status: 1,
      });
    });

    it('throws if only package ids (0Ho) are filtered without a devhub', async () => {
      // Arrange
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());

      // Act & Assert
      try {
        await collector.export({ packages: ['0Ho000000000001AAA'] });
        expect.fail('Expected NoPackageResolved error');
      } catch (err) {
        expect((err as SfError).name).to.equal('NoPackageResolved');
      }
    });
  });

  describe('metadata type resolution', () => {
    it('fetches package members and organizes results', async () => {
      // Arrange
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const labels = garbage.deprecatedMembers['ExternalString'];
      expect(labels).to.not.be.undefined;
      expect(labels.metadataType).to.equal('CustomLabel');
      const labelComponents = labels.components;
      expect(labelComponents.length).to.equal(2);
      expect(labelComponents[0].developerName).to.equal('Test_Label_2');
      expect(labelComponents[0].fullyQualifiedName).to.equal('Test_Label_2');
      expect(labelComponents[1].developerName).to.equal('Test_Label_1');
      expect(labelComponents[1].fullyQualifiedName).to.equal('Test_Label_1');
      const customObjs = garbage.deprecatedMembers['CustomObject'];
      expect(customObjs).to.not.be.undefined;
      expect(customObjs.metadataType).to.equal('CustomObject');
      const customObjsComponents = customObjs.components;
      expect(customObjsComponents.length).to.equal(2);
      expect(customObjsComponents[0].developerName).to.equal('Payment');
      expect(customObjsComponents[0].fullyQualifiedName).to.equal('Payment__c');
      expect(customObjsComponents[1].developerName).to.equal('CompanyData');
      expect(customObjsComponents[1].fullyQualifiedName).to.equal('CompanyData__mdt');
      expect(garbage.deprecatedMembers['Flow']).to.be.undefined;
    });

    it('contains package details for all package members', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/mixed-with-package-infos.json');
      $$.apiMocks.OBSOLETE_FLOW_VERSIONS = { records: [], totalSize: 0, done: true };

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const labels = garbage.deprecatedMembers['ExternalString'];
      labels.components.forEach((labelGarbage) => {
        expect(labelGarbage.deprecatedSinceVersion).to.equal('1.2.3');
        expect(labelGarbage.packageName).to.equal('My Test Package');
      });
      const layouts = garbage.deprecatedMembers['Layout'];
      layouts.components.forEach((layoutGarbage) => {
        expect(layoutGarbage.deprecatedSinceVersion).to.equal('1.2.4');
        expect(layoutGarbage.packageName).to.equal('My Test Package');
      });
    });

    it('custom field > resolves only undeleted custom field components', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/custom-fields.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const customFields = garbage.deprecatedMembers['CustomField'];
      expect(customFields).to.not.be.undefined;
      expect(customFields.metadataType).to.equal('CustomField');
      const fieldsList = customFields.components;
      expect(fieldsList.length).to.equal(2);
      expect(fieldsList[0].developerName).to.equal('HoursPerDay');
      expect(fieldsList[0].fullyQualifiedName).to.equal('Resource__c.HoursPerDay__c');
      expect(fieldsList[1].developerName).to.equal('HourlyRate');
      expect(fieldsList[1].fullyQualifiedName).to.equal('Resource__c.HourlyRate__c');
    });

    it('quick action > resolves quick action components', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/quick-action.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const quickActions = garbage.deprecatedMembers['QuickActionDefinition'];
      expect(quickActions).to.not.be.undefined;
      expect(quickActions.metadataType).to.equal('QuickAction');
      const fieldsList = quickActions.components;
      expect(fieldsList.length).to.equal(1);
      expect(fieldsList[0].developerName).to.equal('New_ChargePilot_Contract');
      expect(fieldsList[0].fullyQualifiedName).to.equal('Account.New_ChargePilot_Contract');
    });

    it('layouts > resolves layout components', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/layouts.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const quickActions = garbage.deprecatedMembers['Layout'];
      expect(quickActions).to.not.be.undefined;
      expect(quickActions.metadataType).to.equal('Layout');
      const fieldsList = quickActions.components;
      expect(fieldsList.length).to.equal(3);
      expect(fieldsList[0].fullyQualifiedName).to.equal('ServiceContract-Service Contract Layout');
      expect(fieldsList[1].fullyQualifiedName).to.equal('Pricebook2-Price Book Layout');
      expect(fieldsList[2].fullyQualifiedName).to.equal('OrganizationProfile__c-Organization Profile Layout');
    });

    it('org has only obsolete flow versions > includes each version', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = { records: [], totalSize: 0, done: true };

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const flowVersions = garbage.deprecatedMembers['FlowDefinition'];
      expect(flowVersions).to.not.be.undefined;
      expect(flowVersions.metadataType).to.equal('Flow');
      const flowsList = flowVersions.components;
      expect(flowsList.length).to.equal(8);
      expect(flowsList[0].fullyQualifiedName).to.equal('My_First_Test_Flow-1');
      expect(flowsList[1].fullyQualifiedName).to.equal('My_First_Test_Flow-2');
      expect(flowsList[2].fullyQualifiedName).to.equal('My_First_Test_Flow-3');
      expect(flowsList[3].fullyQualifiedName).to.equal('My_First_Test_Flow-4');
      expect(flowsList[4].fullyQualifiedName).to.equal('My_First_Test_Flow-5');
      expect(flowsList[5].fullyQualifiedName).to.equal('My_Second_Test_Flow-1');
      expect(flowsList[6].fullyQualifiedName).to.equal('My_Second_Test_Flow-2');
      expect(flowsList[7].fullyQualifiedName).to.equal('My_Second_Test_Flow-3');
    });

    it('has custom metadata types deprecated > includes custom metadata', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/cmd-records.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      const customMetadatas = garbage.deprecatedMembers['CustomMetadataRecord'];
      expect(customMetadatas).to.not.be.undefined;
      expect(customMetadatas.metadataType).to.equal('CustomMetadata');
      const depComponents = customMetadatas.components;
      expect(depComponents.length).to.equal(3);
      expect(customMetadatas.componentCount).to.equal(3);
      expect(depComponents[0].fullyQualifiedName).to.equal('CompanyData.NAME');
      expect(depComponents[1].fullyQualifiedName).to.equal('CompanyData.PHONE');
      expect(depComponents[2].fullyQualifiedName).to.equal('HandlerControl.Invoice');
    });

    it('workflow alerts > resolves entity def and alert name', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/workflow-alerts.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      expect(garbage.unsupported).to.deep.equal([], 'all types implemented');
      const wfAlerts = garbage.deprecatedMembers['WorkflowAlert'];
      expect(wfAlerts).to.not.be.undefined;
      expect(wfAlerts.metadataType).to.equal('WorkflowAlert');
      expect(wfAlerts.componentCount).to.equal(3);
      const depComponents = wfAlerts.components;
      expect(depComponents.length).to.equal(3);
      expect(depComponents[0].fullyQualifiedName).to.equal('Case.Test_Alert_1');
      expect(depComponents[1].fullyQualifiedName).to.equal('CustomObject__c.Test_Alert_2');
      expect(depComponents[2].fullyQualifiedName).to.equal('CustomObject__c.Test_Alert_3');
    });

    it('package members with workflow field updates > resolves with full name', async () => {
      // Arrange
      $$.apiMocks.PACKAGE_2_MEMBERS = parseMockResult<Package2Member>('package-members/workflow-field-updates.json');

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      const garbage = await collector.export();

      // Assert
      expect(garbage.unsupported).to.deep.equal([], 'all types implemented');
      const wfUpdate = garbage.deprecatedMembers['WorkflowFieldUpdate'];
      expect(wfUpdate).to.not.be.undefined;
      expect(wfUpdate.metadataType).to.equal('WorkflowFieldUpdate');
      expect(wfUpdate.componentCount).to.equal(1);
      const depComponents = wfUpdate.components;
      expect(depComponents.length).to.equal(1);
      expect(depComponents[0].fullyQualifiedName).to.equal('Account.My_Test_Field_Update');
    });

    it('emits events with details when resolving with metadata type filter', async () => {
      // Arrange
      const resolveListener = $$.coreTestContext.SANDBOX.stub();

      // Act
      const collector = new GarbageCollector(await $$.targetOrg.getConnection());
      collector.addListener('resolveMemberStatus', resolveListener);
      // the default filtered entities are mocked in $$.FILTERED_ENTITY_DEFINITIONS
      await collector.export({ includeOnly: ['ExternalString', 'CompanyData__mdt', 'Layout'] });

      // Assert
      expect(resolveListener.callCount).to.equal(4);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(resolveListener.args.flat()[0].message).to.contain('ExternalString,CompanyData__mdt,Layout');
      expect(resolveListener.args.flat()[1]).to.deep.contain({ message: 'Resolving 2 ExternalStrings (101)' });
      expect(resolveListener.args.flat()[2]).to.deep.contain({ message: 'Resolving 2 Layouts (00h)' });
      expect(resolveListener.args.flat()[3]).to.deep.contain({
        message: 'Resolving 7 CompanyData__mdt (m00) as CustomMetadata records.',
      });
    });
  });
});

const listViewIgnoreReason = messages.getMessage('infos.not-fully-supported-by-tooling-api', [
  'ListView',
  '00B',
  messages.getMessage('deprecated-list-views-not-accessible'),
  1,
]);
