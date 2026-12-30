// Copyright 2021 Google LLC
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

import * as assert from 'assert';
import {describe, it, afterEach, beforeEach} from 'mocha';
import {expect} from 'chai';
import {GitHub} from '../../src/github';
import {PHPYoshi} from '../../src/strategies/php-yoshi';
import * as sinon from 'sinon';
import {
  assertHasUpdate,
  assertNoHasUpdate,
  buildGitHubFileRaw,
  dateSafe,
} from '../helpers';
import {buildMockConventionalCommit, buildMockCommit} from '../helpers';
import {TagName} from '../../src/util/tag-name';
import {Version} from '../../src/version';
import {Changelog} from '../../src/updaters/changelog';
import {RootComposerUpdatePackages} from '../../src/updaters/php/root-composer-update-packages';
import {PHPClientVersion} from '../../src/updaters/php/php-client-version';
import {DefaultUpdater} from '../../src/updaters/default';
import snapshot = require('snap-shot-it');
import {readFileSync} from 'fs';
import {resolve} from 'path';
import {FileNotFoundError} from '../../src/errors';
import {parseConventionalCommits} from '../../src/commit';

const sandbox = sinon.createSandbox();

describe('PHPYoshi', () => {
  let github: GitHub;
  let getFileStub: sinon.SinonStub;
  const commits = [
    ...buildMockConventionalCommit(
      'fix(deps): update dependency com.google.cloud:google-cloud-storage to v1.120.0',
      ['Client1/foo.php']
    ),
    ...buildMockConventionalCommit(
      'fix(deps): update dependency com.google.cloud:google-cloud-spanner to v1.50.0',
      ['Client2/foo.php', 'Client3/bar.php']
    ),
    ...buildMockConventionalCommit('misc: update common templates'),
  ];
  beforeEach(async () => {
    github = await GitHub.create({
      owner: 'googleapis',
      repo: 'php-yoshi-test-repo',
      defaultBranch: 'main',
    });
    getFileStub = sandbox.stub(github, 'getFileContentsOnBranch');
    getFileStub
      .withArgs('Client1/VERSION', 'main')
      .resolves(buildGitHubFileRaw('1.2.3'));
    getFileStub
      .withArgs('Client2/VERSION', 'main')
      .resolves(buildGitHubFileRaw('2.0.0'));
    getFileStub
      .withArgs('Client3/VERSION', 'main')
      .resolves(buildGitHubFileRaw('0.1.2'));
    getFileStub
      .withArgs('Client1/composer.json', 'main')
      .resolves(
        buildGitHubFileRaw('{"name": "google/client1", "version": "1.2.3"}')
      );
    getFileStub
      .withArgs('Client2/composer.json', 'main')
      .resolves(buildGitHubFileRaw('{"name": "google/client2"}'));
    getFileStub
      .withArgs('Client3/composer.json', 'main')
      .resolves(
        buildGitHubFileRaw(
          '{"name": "google/client3", "extra": {"component": {"entry": "src/Entry.php"}}}'
        )
      );
  });
  afterEach(() => {
    sandbox.restore();
  });
  describe('buildReleasePullRequest', () => {
    it('returns release PR changes with defaultInitialVersion', async () => {
      const expectedVersion = '1.0.0';
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = undefined;
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      expect(release!.version?.toString()).to.eql(expectedVersion);
      snapshot(dateSafe(release!.body.toString()));
    });
    it('returns release PR changes with semver patch bump', async () => {
      const expectedVersion = '0.123.5';
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = {
        tag: new TagName(Version.parse('0.123.4'), 'google-cloud-automl'),
        sha: 'abc123',
        notes: 'some notes',
      };
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      expect(release!.version?.toString()).to.eql(expectedVersion);
      snapshot(dateSafe(release!.body.toString()));
    });
    it('includes misc commits', async () => {
      const expectedVersion = '0.123.5';
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = {
        tag: new TagName(Version.parse('0.123.4'), 'google-cloud-automl'),
        sha: 'abc123',
        notes: 'some notes',
      };
      const release = await strategy.buildReleasePullRequest(
        [
          {
            sha: 'def234',
            message: 'misc: some miscellaneous task',
            files: ['Client3/README.md'],
          },
        ],
        latestRelease
      );
      expect(release!.version?.toString()).to.eql(expectedVersion);
      snapshot(dateSafe(release!.body.toString()));
    });
  });
  describe('buildUpdates', () => {
    it('builds common files', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = undefined;
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      const updates = release!.updates;
      assertHasUpdate(updates, 'CHANGELOG.md', Changelog);
      assertHasUpdate(updates, 'composer.json', RootComposerUpdatePackages);
      assertHasUpdate(updates, 'VERSION', DefaultUpdater);
    });

    it('omits changelog if skipChangelog=true', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
        skipChangelog: true,
      });
      const latestRelease = undefined;
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      const updates = release!.updates;
      assertNoHasUpdate(updates, 'CHANGELOG.md');
      assertHasUpdate(updates, 'composer.json', RootComposerUpdatePackages);
      assertHasUpdate(updates, 'VERSION', DefaultUpdater);
    });

    it('finds touched components', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = undefined;
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      const updates = release!.updates;
      assertHasUpdate(updates, 'Client1/VERSION', DefaultUpdater);
      assertHasUpdate(
        updates,
        'Client1/composer.json',
        RootComposerUpdatePackages
      );
      assertHasUpdate(updates, 'Client2/VERSION', DefaultUpdater);
      assertHasUpdate(updates, 'Client2/composer.json');
      assertHasUpdate(updates, 'Client3/VERSION', DefaultUpdater);
      assertHasUpdate(updates, 'Client3/composer.json');
      assertHasUpdate(updates, 'Client3/src/Entry.php', PHPClientVersion);
    });
    it('ignores non client top level directories', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = undefined;
      const commits = [
        ...buildMockConventionalCommit(
          'fix(deps): update dependency com.google.cloud:google-cloud-storage to v1.120.0',
          ['Client1/foo.php', '.git/release-please.yml']
        ),
        ...buildMockConventionalCommit(
          'fix(deps): update dependency com.google.cloud:google-cloud-spanner to v1.50.0',
          ['Client2/foo.php', 'Client3/bar.php']
        ),
        ...buildMockConventionalCommit('misc: update common templates'),
      ];
      getFileStub
        .withArgs('.git/VERSION', 'main')
        .rejects(new FileNotFoundError('.git/VERSION'));
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      const updates = release!.updates;
      assertHasUpdate(updates, 'Client1/VERSION', DefaultUpdater);
      assertHasUpdate(
        updates,
        'Client1/composer.json',
        RootComposerUpdatePackages
      );
      assertHasUpdate(updates, 'Client2/VERSION', DefaultUpdater);
      assertHasUpdate(updates, 'Client2/composer.json');
      assertHasUpdate(updates, 'Client3/VERSION', DefaultUpdater);
      assertHasUpdate(updates, 'Client3/composer.json');
      assertHasUpdate(updates, 'Client3/src/Entry.php', PHPClientVersion);
    });
    it('updates component composer version', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const latestRelease = undefined;
      const release = await strategy.buildReleasePullRequest(
        commits,
        latestRelease
      );
      const updates = release!.updates;
      assertHasUpdate(
        updates,
        'Client1/composer.json',
        RootComposerUpdatePackages
      );
      const client1Composer = updates.find(update => {
        return update.path === 'Client1/composer.json';
      });
      const newContent = client1Composer!.updater.updateContent(
        '{"name":"google/client1","version":"1.2.3"}'
      );
      expect(newContent).to.eql('{"name":"google/client1","version":"1.2.4"}');
    });
    it('can override the version from BEGIN_VERSION_OVERRIDE body', async () => {
      const commit = buildMockCommit('chore: some commit');
      const body =
        'BEGIN_VERSION_OVERRIDE\nClient1: 1.3.0\nClient2: 2.0.0-RC1\nEND_VERSION_OVERRIDE';
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body,
      };
      // Add a commit with a version override
      commits.push(...parseConventionalCommits([commit]));

      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });

      const release = await strategy.buildReleasePullRequest(commits);
      const updates = release!.updates;
      const client1Version = assertHasUpdate(updates, 'Client1/VERSION');
      const client2Version = assertHasUpdate(updates, 'Client2/VERSION');
      expect(client1Version.updater.updateContent('')).to.eql('1.3.0\n');
      expect(client2Version.updater.updateContent('')).to.eql('2.0.0-RC1\n');
    });
    it('ignores a version override when the pull request body is not trusted', async () => {
      const commit = buildMockCommit('chore: some commit');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body: 'BEGIN_VERSION_OVERRIDE\nClient1: 9.0.0\nEND_VERSION_OVERRIDE',
        commitOverrideTrusted: false,
      };
      commits.push(...parseConventionalCommits([commit]));

      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });

      const release = await strategy.buildReleasePullRequest(commits);
      const client1Version = assertHasUpdate(
        release!.updates,
        'Client1/VERSION'
      );
      expect(client1Version.updater.updateContent('')).to.not.eql('9.0.0\n');
    });
    it('accepts a version override with a leading v', async () => {
      const commit = buildMockCommit('chore: some commit');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body: 'BEGIN_VERSION_OVERRIDE\nClient1: v1.3.0\nEND_VERSION_OVERRIDE',
      };
      commits.push(...parseConventionalCommits([commit]));

      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });

      const release = await strategy.buildReleasePullRequest(commits);
      const client1Version = assertHasUpdate(
        release!.updates,
        'Client1/VERSION'
      );
      expect(client1Version.updater.updateContent('')).to.eql('1.3.0\n');
    });
    it('rejects a version override that is not a version', async () => {
      for (const version of ['1.3.0rc1', '1.3', '1.3.0 beta', 'next']) {
        const commit = buildMockCommit('chore: some commit');
        commit.pullRequest = {
          headBranchName: 'fix-something',
          baseBranchName: 'main',
          number: 123,
          title: 'chore: some commit',
          labels: [],
          files: [],
          body: `BEGIN_VERSION_OVERRIDE\nClient1: ${version}\nEND_VERSION_OVERRIDE`,
        };
        const strategy = new PHPYoshi({
          targetBranch: 'main',
          github,
        });
        await assert.rejects(
          strategy.buildReleasePullRequest([
            ...commits,
            ...parseConventionalCommits([commit]),
          ]),
          new RegExp(`invalid version override for Client1: "${version}"`)
        );
      }
    });
    it('ignores blank lines in a version override', async () => {
      const commit = buildMockCommit('chore: some commit');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body: 'BEGIN_VERSION_OVERRIDE\nClient1: 1.3.0\n\nClient2: 2.1.0\r\nEND_VERSION_OVERRIDE',
      };
      commits.push(...parseConventionalCommits([commit]));

      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });

      const release = await strategy.buildReleasePullRequest(commits);
      const updates = release!.updates;
      const client1Version = assertHasUpdate(updates, 'Client1/VERSION');
      const client2Version = assertHasUpdate(updates, 'Client2/VERSION');
      expect(client1Version.updater.updateContent('')).to.eql('1.3.0\n');
      expect(client2Version.updater.updateContent('')).to.eql('2.1.0\n');
    });
    it('rejects a version override line without a colon', async () => {
      const commit = buildMockCommit('chore: some commit');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body: 'BEGIN_VERSION_OVERRIDE\nClient1 1.3.0\nEND_VERSION_OVERRIDE',
      };
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      await assert.rejects(
        strategy.buildReleasePullRequest([
          ...commits,
          ...parseConventionalCommits([commit]),
        ]),
        /invalid version override line: "Client1 1.3.0"/
      );
    });
    it('rejects a version override line without a version', async () => {
      for (const line of ['Client1:', 'Client1:   ']) {
        const commit = buildMockCommit('chore: some commit');
        commit.pullRequest = {
          headBranchName: 'fix-something',
          baseBranchName: 'main',
          number: 123,
          title: 'chore: some commit',
          labels: [],
          files: [],
          body: `BEGIN_VERSION_OVERRIDE\n${line}\nClient2: 2.1.0\nEND_VERSION_OVERRIDE`,
        };
        const strategy = new PHPYoshi({
          targetBranch: 'main',
          github,
        });
        await assert.rejects(
          strategy.buildReleasePullRequest([
            ...commits,
            ...parseConventionalCommits([commit]),
          ]),
          /invalid version override line: "Client1:"/
        );
      }
    });
    it('ignores an invalid version override for an unchanged directory', async () => {
      const commit = buildMockCommit('chore: some commit');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'chore: some commit',
        labels: [],
        files: [],
        body: 'BEGIN_VERSION_OVERRIDE\nOtherClient: next\nEND_VERSION_OVERRIDE',
      };
      commits.push(...parseConventionalCommits([commit]));

      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });

      const release = await strategy.buildReleasePullRequest(commits);
      assertHasUpdate(release!.updates, 'Client1/VERSION');
    });
  });
  describe('buildRelease', () => {
    it('parses the release notes', async () => {
      const strategy = new PHPYoshi({
        targetBranch: 'main',
        github,
      });
      const body = readFileSync(
        resolve('./test/fixtures/release-notes/legacy-php-yoshi.txt'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const mergedPullRequest = {
        headBranchName: 'release-please--branches--main',
        baseBranchName: 'main',
        number: 123,
        title: 'chore(main): release 0.173.0',
        body,
        labels: ['autorelease: pending'],
        files: [],
        sha: 'abc123',
      };
      const release = await strategy.buildRelease(mergedPullRequest);
      expect(release).to.not.be.undefined;
      snapshot(release!.notes);
      expect(release!.name).to.eql('v0.173.0');
      expect(release!.sha).to.eql('abc123');
      expect(release!.tag.toString()).to.eql('v0.173.0');
    });
  });
});
