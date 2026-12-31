// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {afterEach, beforeEach, describe, it} from 'mocha';
import {expect} from 'chai';
import * as sinon from 'sinon';
import {GitHub} from '../../src';
import {FileNotFoundError} from '../../src/errors';
import {NuGet} from '../../src/strategies/nuget';
import {Changelog} from '../../src/updaters/changelog';
import {CompositeUpdater} from '../../src/updaters/composite';
import {Nuspec} from '../../src/updaters/dotnet/nuspec';
import {Generic} from '../../src/updaters/generic';
import {TagName} from '../../src/util/tag-name';
import {Version} from '../../src/version';
import {
  assertHasUpdate,
  assertHasUpdates,
  assertNoHasUpdate,
  buildGitHubFileRaw,
  buildMockConventionalCommit,
} from '../helpers';

const sandbox = sinon.createSandbox();

const COMMITS = [
  ...buildMockConventionalCommit('fix(deps): update dependency'),
  ...buildMockConventionalCommit('chore: update common templates'),
];

const NUSPEC_WITH_XMLNS = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2010/07/nuspec.xsd">
  <metadata>
    <id>My.NuGet.Package</id>
    <version>1.2.3</version>
    <authors>Author</authors>
    <description>Sample package</description>
  </metadata>
</package>
`;

const NUSPEC_WITHOUT_XMLNS = `<?xml version="1.0" encoding="utf-8"?>
<package>
  <metadata>
    <id>My.Plain.Package</id>
    <version>1.2.3</version>
    <releaseNotes>Previous notes</releaseNotes>
    <!-- x-release-please-version: 1.2.3 -->
  </metadata>
</package>
`;

describe('NuGet', () => {
  let github: GitHub;
  beforeEach(async () => {
    github = await GitHub.create({
      owner: 'googleapis',
      repo: 'nuget-test-repo',
      defaultBranch: 'main',
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('getDefaultPackageName', () => {
    it('extracts package id from nuspec with xmlns', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['My.NuGet.Package.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('My.NuGet.Package.nuspec', 'main')
        .resolves(buildGitHubFileRaw(NUSPEC_WITH_XMLNS));

      expect(await strategy.getDefaultPackageName()).to.eql('My.NuGet.Package');
    });

    it('extracts package id from nuspec without xmlns', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['My.Plain.Package.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('My.Plain.Package.nuspec', 'main')
        .resolves(buildGitHubFileRaw(NUSPEC_WITHOUT_XMLNS));

      expect(await strategy.getDefaultPackageName()).to.eql('My.Plain.Package');
    });

    it('returns undefined when no nuspec files are found', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves([]);

      expect(await strategy.getDefaultPackageName()).to.be.undefined;
    });

    it('returns undefined when nuspec has no id element', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['MissingId.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('MissingId.nuspec', 'main')
        .resolves(
          buildGitHubFileRaw(
            '<package><metadata><version>1.0.0</version></metadata></package>'
          )
        );

      expect(await strategy.getDefaultPackageName()).to.be.undefined;
    });

    it('returns undefined when nuspec file is not found', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['Missing.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('Missing.nuspec', 'main')
        .rejects(new FileNotFoundError('Missing.nuspec'));

      expect(await strategy.getDefaultPackageName()).to.be.undefined;
    });
  });

  describe('buildReleasePullRequest', () => {
    it('returns release PR changes with defaultInitialVersion', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
        component: 'My.NuGet.Package',
      });

      sandbox.stub(github, 'findFilesByExtensionAndRef').resolves([]);

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        undefined
      );
      expect(release?.version?.toString()).to.eql('1.0.0');
    });

    it('returns release PR changes with semver patch bump', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
        component: 'My.NuGet.Package',
      });

      sandbox.stub(github, 'findFilesByExtensionAndRef').resolves([]);

      const latestRelease = {
        tag: new TagName(Version.parse('0.123.4'), 'My.NuGet.Package'),
        sha: 'abc123',
        notes: 'some notes',
      };

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        latestRelease
      );
      expect(release?.version?.toString()).to.eql('0.123.5');
    });

    it('detects a default component from nuspec id', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['My.NuGet.Package.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('My.NuGet.Package.nuspec', 'main')
        .resolves(buildGitHubFileRaw(NUSPEC_WITH_XMLNS));

      const latestRelease = {
        tag: new TagName(Version.parse('1.2.3'), 'My.NuGet.Package'),
        sha: 'abc123',
        notes: 'some notes',
      };

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        latestRelease
      );

      expect(release?.version?.toString()).to.eql('1.2.4');
      expect(release?.title.toString()).to.eql(
        'chore(main): release My.NuGet.Package 1.2.4'
      );
    });
  });

  describe('buildUpdates', () => {
    it('updates nuspec files and changelog', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
        component: 'My.NuGet.Package',
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['PackageA.nuspec', 'sub/PackageB.nuspec']);

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        undefined
      );

      const updates = release!.updates;
      assertHasUpdate(updates, 'CHANGELOG.md', Changelog);
      const compositeA = assertHasUpdates(
        updates,
        'PackageA.nuspec',
        Nuspec,
        Generic
      ) as CompositeUpdater;
      const compositeB = assertHasUpdates(
        updates,
        'sub/PackageB.nuspec',
        Nuspec,
        Generic
      ) as CompositeUpdater;

      const updatedWithXmlns = compositeA.updateContent(NUSPEC_WITH_XMLNS);
      expect(updatedWithXmlns).to.include('<version>1.0.0</version>');
      expect(updatedWithXmlns).to.not.include('<version>1.2.3</version>');
      expect(updatedWithXmlns).to.include('<releaseNotes>');
      expect(updatedWithXmlns).to.include('Bug Fixes');
      expect(updatedWithXmlns).to.include('update dependency');

      const updatedWithoutXmlns =
        compositeB.updateContent(NUSPEC_WITHOUT_XMLNS);
      expect(updatedWithoutXmlns).to.include('<version>1.0.0</version>');
      expect(updatedWithoutXmlns).to.include('<releaseNotes>');
      expect(updatedWithoutXmlns).to.include('update dependency');
      expect(updatedWithoutXmlns).to.not.include('Previous notes');
      expect(updatedWithoutXmlns).to.include(
        '<!-- x-release-please-version: 1.0.0 -->'
      );
    });

    it('omits changelog if skipChangelog=true', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
        component: 'My.NuGet.Package',
        skipChangelog: true,
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', '.')
        .resolves(['PackageA.nuspec']);

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        undefined
      );

      const updates = release!.updates;
      assertNoHasUpdate(updates, 'CHANGELOG.md');
      assertHasUpdates(updates, 'PackageA.nuspec', Nuspec, Generic);
    });

    it('respects path prefix', async () => {
      const strategy = new NuGet({
        targetBranch: 'main',
        github,
        path: 'packages/my-pkg',
      });

      sandbox
        .stub(github, 'findFilesByExtensionAndRef')
        .withArgs('nuspec', 'main', 'packages/my-pkg')
        .resolves(['My.NuGet.Package.nuspec']);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('packages/my-pkg/My.NuGet.Package.nuspec', 'main')
        .resolves(buildGitHubFileRaw(NUSPEC_WITH_XMLNS));

      const release = await strategy.buildReleasePullRequest(
        COMMITS,
        undefined
      );

      const updates = release!.updates;
      assertHasUpdate(updates, 'packages/my-pkg/CHANGELOG.md', Changelog);
      assertHasUpdates(
        updates,
        'packages/my-pkg/My.NuGet.Package.nuspec',
        Nuspec,
        Generic
      );
    });
  });
});
