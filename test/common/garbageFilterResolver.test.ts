import { expect } from 'chai';
import { SfProject } from '@salesforce/core';
import { TestContext } from '@salesforce/core/testSetup';
import { resolvePackageFilter } from '../../src/garbage-collection/index.js';

describe('garbage filter resolver', () => {
  const $$ = new TestContext();

  it('keeps all packages and maps aliases to package ids (0Ho)', async () => {
    // Arrange
    const aliases: Record<string, string> = { 'Test Package': '0Ho000000000001AAA', 'Test Package@1.0.0-1': '04t0000' };
    $$.SANDBOX.stub(SfProject, 'resolve').resolves({
      getPackageIdFromAlias: (alias: string) => aliases[alias],
    } as unknown as SfProject);

    // Act
    const filter = await resolvePackageFilter(() => {}, [
      'Test Package',
      'Test Package@1.0.0-1',
      'Other',
      '0330X0000000000AAA',
    ]);

    // Assert
    expect(filter).to.deep.equal({
      packages: ['Test Package', 'Test Package@1.0.0-1', 'Other', '0330X0000000000AAA'],
      packageAliases: { 'Test Package': '0Ho000000000001AAA' },
    });
  });

  it('returns packages without aliases outside of a project', async () => {
    // Act
    const filter = await resolvePackageFilter(() => {}, ['Test Package']);

    // Assert
    expect(filter).to.deep.equal({ packages: ['Test Package'] });
  });
});
