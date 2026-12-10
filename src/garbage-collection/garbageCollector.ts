import EventEmitter from 'node:events';
import { Connection, Messages, SfError } from '@salesforce/core';
import QueryRunner from '../common/utils/queryRunner.js';
import { EntityDefinition, InstalledSubscriberPackage, Package2, Package2Member } from '../types/sfToolingApiTypes.js';
import { CommandStatusEvent, ProcessingStatus } from '../common/comms/processingEvents.js';
import QueryBuilder from '../common/utils/queryBuilder.js';
import { GarbageFilter, PackageGarbageResult } from './packageGarbageTypes.js';
import {
  PACKAGE_2,
  PACKAGE_MEMBER_BASE,
  ALL_DEPRECATED_PACKAGE_MEMBERS,
  INSTALLED_SUBSCRIBER_PACKAGES,
} from './queries.js';
import ToolingApiConnection from './toolingApiConnection.js';
import PackageMemberFilter from './packageMemberFilter.js';
import TrashBin from './trashBin.js';

const PACKAGE_2_PREFIX = '0Ho';
const SUBSCRIBER_PACKAGE_PREFIX = '033';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@j-schreiber/sf-plugin', 'garbagecollection');

export default class GarbageCollector extends EventEmitter {
  private readonly toolingObjectsRunner: QueryRunner;
  private readonly toolingApiCache: ToolingApiConnection;
  private readonly devhubQueryRunner?: QueryRunner;

  public constructor(private readonly targetOrgConnection: Connection, private readonly devhubConnection?: Connection) {
    super();
    this.toolingObjectsRunner = new QueryRunner(this.targetOrgConnection.tooling);
    this.toolingApiCache = ToolingApiConnection.getInstance(this.targetOrgConnection);
    if (this.devhubConnection) {
      this.devhubQueryRunner = new QueryRunner(this.devhubConnection.tooling);
    }
  }

  //      PUBLIC STATIC

  public static newInstance(targetOrgConnection: Connection, devhubConnection?: Connection): GarbageCollector {
    return new GarbageCollector(targetOrgConnection, devhubConnection);
  }

  //      PUBLIC API

  public async export(filter?: GarbageFilter): Promise<PackageGarbageResult> {
    const bin = new TrashBin(this.targetOrgConnection);
    bin.on('resolve', (payload: CommandStatusEvent) => {
      this.emitResolveStatus(payload.message!);
    });
    this.parseInputs(filter);
    const members = await this.fetchPackageMembers2(filter);
    await this.resolveSubscriberPackage(members);
    await bin.pushPackageMembers(members);
    return bin.format();
  }

  //      PRIVATE ZONE

  private parseInputs(filter?: GarbageFilter): void {
    if (filter?.packages && filter.packages.length > 0) {
      this.emit('resolveMemberStatus', {
        status: ProcessingStatus.InProgress,
        message: messages.getMessage('infos.packages-filter-active', [filter.packages.join(',')]),
      });
    }
    if (filter?.includeOnly && filter.includeOnly.length > 0) {
      this.emit('resolveMemberStatus', {
        status: ProcessingStatus.InProgress,
        message: messages.getMessage('infos.metadata-filter-active', [filter.includeOnly.join(',')]),
      });
    }
  }

  private async fetchPackageMembers2(filter?: GarbageFilter): Promise<Package2Member[]> {
    const filteredEntityDefs = await this.toolingApiCache.resolveEntityDefinitionNames(filter?.includeOnly);
    const memberFilter = new PackageMemberFilter(await this.resolveSubscriberPackageIds(filter), filteredEntityDefs);
    const packageMembers = await this.toolingObjectsRunner.fetchRecords<Package2Member>(
      buildPackageMemberQueryString(filteredEntityDefs, filter)
    );
    packageMembers.push(...(await this.buildFlowPackageMembers()));
    return packageMembers.filter((member) => memberFilter.isAllowed(member));
  }

  private async buildFlowPackageMembers(): Promise<Package2Member[]> {
    const packagedFlowDefinitions = await this.toolingObjectsRunner.fetchRecords<Package2Member>(
      QueryBuilder.sanitise(`${PACKAGE_MEMBER_BASE} WHERE SubjectKeyPrefix = '300'`)
    );
    return packagedFlowDefinitions;
  }

  /**
   * Resolves the packages filter to subscriber package ids (033), which package members
   * reference. Accepts subscriber package ids (033, used as is), package ids (0Ho, resolved
   * on the devhub), package aliases (resolved on the devhub, falls back to name) and package
   * names or namespaces (resolved on the target org, case-insensitive). Throws, if a filter is set,
   * but none of its packages resolve: an unresolved filter must never widen to all packages.
   *
   * @param filter
   * @returns Subscriber package ids. Empty, if no filter is set.
   */
  private async resolveSubscriberPackageIds(filter?: GarbageFilter): Promise<string[]> {
    const packages = filter?.packages;
    if (!packages || packages.length === 0) {
      return [];
    }
    const aliases = filter.packageAliases ?? {};
    const subscriberPackageIds = new Set(packages.filter((pkg) => pkg.startsWith(SUBSCRIBER_PACKAGE_PREFIX)));
    const packageIds = packages.filter((pkg) => pkg.startsWith(PACKAGE_2_PREFIX));
    packageIds.push(...packages.filter((pkg) => pkg in aliases).map((alias) => aliases[alias]));
    const resolvedPackageIds = await this.resolvePackageIds(packageIds);
    resolvedPackageIds.forEach((subscriberPackageId) => subscriberPackageIds.add(subscriberPackageId));
    const names = packages.filter(
      (pkg) =>
        !pkg.startsWith(SUBSCRIBER_PACKAGE_PREFIX) &&
        !pkg.startsWith(PACKAGE_2_PREFIX) &&
        !resolvedPackageIds.has(aliases[pkg])
    );
    if (names.length > 0) {
      const installed = await this.toolingObjectsRunner.fetchRecords<
        Pick<InstalledSubscriberPackage, 'SubscriberPackageId' | 'SubscriberPackage'>
      >(INSTALLED_SUBSCRIBER_PACKAGES);
      names.forEach((name) => {
        const matches = installed.filter((pkg) => matchesNameOrNamespace(pkg.SubscriberPackage, name));
        if (matches.length === 0) {
          this.emitResolveStatus(
            messages.getMessage('warnings.failed-to-resolve-package-name', [
              name,
              this.targetOrgConnection.getUsername(),
            ])
          );
        }
        matches.forEach((pkg) => {
          this.emitResolveStatus(messages.getMessage('infos.resolved-package-name', [name, pkg.SubscriberPackageId]));
          subscriberPackageIds.add(pkg.SubscriberPackageId!);
        });
      });
    }
    if (subscriberPackageIds.size === 0) {
      throw new SfError(messages.getMessage('errors.no-package-resolved', [packages.join(', ')]), 'NoPackageResolved');
    }
    return [...subscriberPackageIds];
  }

  /**
   * Resolves package ids (0Ho) to subscriber package ids (033) on the devhub. Never throws:
   * without a devhub, or if the devhub cannot query packages, the ids stay unresolved.
   *
   * @param packageIds
   * @returns Map of resolved package ids (0Ho) to subscriber package ids (033)
   */
  private async resolvePackageIds(packageIds: string[]): Promise<Map<string, string>> {
    const resolved = new Map<string, string>();
    if (packageIds.length === 0) {
      return resolved;
    }
    if (!this.devhubQueryRunner) {
      this.emitResolveStatus(messages.getMessage('warnings.no-devhub-for-package-ids', [packageIds.join(', ')]));
      return resolved;
    }
    let package2s: Package2[];
    try {
      package2s = await this.devhubQueryRunner.fetchRecords<Package2>(
        `${PACKAGE_2} WHERE ${QueryBuilder.buildParamListFilter('Id', packageIds)}`
      );
    } catch (err) {
      // a sandbox, an org that is not a devhub or a user without packaging permissions
      // cannot query Package2 ("sObject type 'Package2' is not supported")
      this.emitResolveStatus(
        messages.getMessage('warnings.devhub-cannot-query-packages', [
          this.devhubConnection!.getUsername(),
          packageIds.join(', '),
          err instanceof Error ? err.message : String(err),
        ])
      );
      return resolved;
    }
    package2s.forEach((p2) => {
      this.emitResolveStatus(messages.getMessage('infos.resolved-package-id', [p2.Id, p2.SubscriberPackageId]));
      resolved.set(p2.Id, p2.SubscriberPackageId);
    });
    packageIds
      .filter((id) => !resolved.has(id))
      .forEach((id) => {
        this.emitResolveStatus(
          messages.getMessage('warnings.failed-to-resolved-package-id', [id, this.devhubConnection!.getUsername()])
        );
      });
    return resolved;
  }

  private async resolveSubscriberPackage(members: Package2Member[]): Promise<void> {
    const uniqueIds = [...new Set(members.map((member) => member.SubscriberPackageId))];
    const packages = await this.toolingApiCache.resolveSubscriberPackageIds(uniqueIds);
    for (const member of members) {
      member.SubscriberPackage = packages.get(member.SubscriberPackageId);
    }
  }

  private emitResolveStatus(message: string): void {
    this.emit('resolveMemberStatus', {
      status: ProcessingStatus.InProgress,
      message,
    });
  }
}

function matchesNameOrNamespace(
  pkg: InstalledSubscriberPackage['SubscriberPackage'],
  nameOrNamespace: string
): boolean {
  const value = nameOrNamespace.toLowerCase();
  return pkg?.Name?.toLowerCase() === value || pkg?.NamespacePrefix?.toLowerCase() === value;
}

function buildPackageMemberQueryString(entityDefs: EntityDefinition[], filter?: GarbageFilter): string {
  let queryString;
  if (filter?.includeOnly && filter.includeOnly.length > 0) {
    const keyPrefixFilter = QueryBuilder.buildParamListFilter(
      'SubjectKeyPrefix',
      entityDefs.map((def) => def.KeyPrefix)
    );
    queryString = QueryBuilder.sanitise(`${PACKAGE_MEMBER_BASE} 
        WHERE SubjectManageableState IN ('deprecatedEditable', 'deprecated')
        AND ${keyPrefixFilter}
        AND SubjectKeyPrefix NOT IN ('300')
        ORDER BY SubjectKeyPrefix`);
  } else {
    queryString = ALL_DEPRECATED_PACKAGE_MEMBERS;
  }
  return queryString;
}
