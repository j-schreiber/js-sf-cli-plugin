import { Connection, Messages, Org, SfError, SfProject } from '@salesforce/core';
import { GarbageFilter } from './packageGarbageTypes.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const genericMessages = Messages.loadMessages('@j-schreiber/sf-plugin', 'garbagecollection');

type InfoLogger = (message: string) => void;

const PACKAGE_ID_PREFIXES = ['0Ho', '033'];

/**
 * Resolves aliases from sfdx-project.json to package ids (0Ho). All packages are returned
 * unchanged; aliases that map to a package id are added to `packageAliases`, so the garbage
 * collector can resolve them on the devhub and fall back to the alias as package name.
 */
export async function resolvePackageFilter(
  info: InfoLogger,
  packages?: string[]
): Promise<Pick<GarbageFilter, 'packages' | 'packageAliases'>> {
  const isId = (pkg: string): boolean => PACKAGE_ID_PREFIXES.some((prefix) => pkg.startsWith(prefix));
  if (packages === undefined || packages.every(isId)) {
    return { packages };
  }
  const project = await resolveProject(info);
  const packageAliases: Record<string, string> = {};
  packages
    .filter((pkg) => !isId(pkg))
    .forEach((pkg) => {
      const aliasedId = project?.getPackageIdFromAlias(pkg);
      if (aliasedId?.startsWith('0Ho')) {
        packageAliases[pkg] = aliasedId;
      }
    });
  return Object.keys(packageAliases).length > 0 ? { packages, packageAliases } : { packages };
}

/**
 * Resolves the devhub connection. Falls back to target org, if it is a devhub.
 */
export function resolveDevhub(targetOrg: Org, devhubOrg?: Org, apiVersion?: string): Connection | undefined {
  if (devhubOrg && !devhubOrg.isDevHubOrg()) {
    throw new SfError(`Not a devhub org: ${devhubOrg.getUsername()!}`, 'NoValidDevhub');
  }
  if (targetOrg.isDevHubOrg() && !devhubOrg) {
    return targetOrg.getConnection(apiVersion);
  }
  return devhubOrg?.getConnection(apiVersion);
}

async function resolveProject(info: InfoLogger): Promise<SfProject | undefined> {
  try {
    return await SfProject.resolve();
  } catch (err) {
    if (err instanceof SfError) {
      info(genericMessages.getMessage('infos.not-a-sfdx-project', [err.name]));
    } else {
      info(genericMessages.getMessage('infos.unknown-error-initialising-project'));
    }
    info(genericMessages.getMessage('infos.package-aliases-not-supported'));
  }
  return undefined;
}
