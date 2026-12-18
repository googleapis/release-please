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

import {describe, it, beforeEach, afterEach} from 'mocha';
import {
  Manifest,
  CandidateReleasePullRequest,
  ManifestOptions,
} from '../src/manifest';
import {Merge} from '../src/plugins/merge';
import {GitHub, ReleaseOptions} from '../src/github';
import * as githubModule from '../src/github';
import * as sinon from 'sinon';
import {
  buildGitHubFileContent,
  buildGitHubFileRaw,
  stubSuggesterWithSnapshot,
  assertHasUpdate,
  dateSafe,
  safeSnapshot,
  mockCommits,
  mockReleases,
  mockTags,
  assertNoHasUpdate,
  mockReleaseData,
} from './helpers';
import {expect} from 'chai';
import * as assert from 'assert';
import {Version} from '../src/version';
import {PullRequest} from '../src/pull-request';
import {readFileSync} from 'fs';
import {resolve} from 'path';
import * as pluginFactory from '../src/factories/plugin-factory';
import {SentenceCase} from '../src/plugins/sentence-case';
import {NodeWorkspace} from '../src/plugins/node-workspace';
import {CargoWorkspace} from '../src/plugins/cargo-workspace';
import {PullRequestTitle} from '../src/util/pull-request-title';
import {PullRequestBody} from '../src/util/pull-request-body';
import {RawContent} from '../src/updaters/raw-content';
import {TagName} from '../src/util/tag-name';
import snapshot = require('snap-shot-it');
import {
  DuplicateReleaseError,
  FileNotFoundError,
  ConfigurationError,
  GitHubAPIError,
} from '../src/errors';
import {RequestError} from '@octokit/request-error';
import * as nock from 'nock';
import {LinkedVersions} from '../src/plugins/linked-versions';
import {MavenWorkspace} from '../src/plugins/maven-workspace';
const fetch = require('node-fetch');

nock.disableNetConnect();

const sandbox = sinon.createSandbox();
const fixturesPath = './test/fixtures';

function mockPullRequests(
  github: GitHub,
  openPullRequests: PullRequest[],
  mergedPullRequests: PullRequest[] = [],
  closedPullRequests: PullRequest[] = []
): sinon.SinonStub {
  async function* fakeGenerator() {
    for (const pullRequest of openPullRequests) {
      yield pullRequest;
    }
  }
  async function* mergedGenerator() {
    for (const pullRequest of mergedPullRequests) {
      yield pullRequest;
    }
  }
  async function* closedGenerator() {
    for (const pullRequest of closedPullRequests) {
      yield pullRequest;
    }
  }
  return sandbox
    .stub(github, 'pullRequestIterator')
    .withArgs(sinon.match.string, 'OPEN')
    .returns(fakeGenerator())
    .withArgs(sinon.match.string, 'MERGED')
    .returns(mergedGenerator())
    .withArgs(sinon.match.string, 'CLOSED')
    .returns(closedGenerator());
}

function mockCreateRelease(
  github: GitHub,
  releases: {
    id: number;
    sha: string;
    tagName: string;
    draft?: boolean;
    prerelease?: boolean;
    duplicate?: boolean;
  }[]
): sinon.SinonStub {
  const releaseStub = sandbox.stub(github, 'createRelease');
  for (const {id, sha, tagName, draft, duplicate} of releases) {
    const stub = releaseStub.withArgs(
      sinon.match.has(
        'tag',
        sinon.match((tag: TagName) => tag.toString() === tagName)
      )
    );
    if (duplicate) {
      stub.rejects(
        new DuplicateReleaseError(
          new RequestError('dup', 400, {
            response: {
              headers: {},
              status: 400,
              url: '',
              data: '',
            },
            request: {
              headers: {},
              method: 'POST',
              url: '',
            },
          }),
          tagName
        )
      );
    } else {
      stub.resolves({
        id,
        tagName,
        sha,
        url: 'https://path/to/release',
        notes: 'some release notes',
        draft,
      });
    }
  }
  return releaseStub;
}

function pullRequestBody(path: string): string {
  return readFileSync(resolve(fixturesPath, path), 'utf8').replace(
    /\r\n/g,
    '\n'
  );
}

const MULTIPLE_RELEASE_TAGS = [
  'bot-config-utils-v3.2.0',
  'label-utils-v1.1.0',
  'object-selector-v1.1.0',
  'datastore-lock-v2.1.0',
];

// A merged release PR (#1234) carrying release-notes/multiple.txt on
// headBranchName, and a manifest for the four node packages it releases.
function setUpMultipleNodeRelease(
  github: GitHub,
  headBranchName: string,
  manifestOptions: ManifestOptions
): Manifest {
  mockPullRequests(
    github,
    [],
    [
      {
        headBranchName,
        baseBranchName: 'main',
        number: 1234,
        title: 'chore: release main',
        body: pullRequestBody('release-notes/multiple.txt'),
        labels: ['autorelease: pending'],
        files: [],
        sha: 'abc123',
      },
    ]
  );
  const getFileContentsStub = sandbox.stub(github, 'getFileContentsOnBranch');
  for (const name of [
    'bot-config-utils',
    'label-utils',
    'object-selector',
    'datastore-lock',
  ]) {
    getFileContentsStub
      .withArgs(`packages/${name}/package.json`, 'main')
      .resolves(
        buildGitHubFileRaw(
          JSON.stringify({name: `@google-automations/${name}`})
        )
      );
  }
  return new Manifest(
    github,
    'main',
    {
      'packages/bot-config-utils': {releaseType: 'node'},
      'packages/label-utils': {releaseType: 'node'},
      'packages/object-selector': {releaseType: 'node'},
      'packages/datastore-lock': {releaseType: 'node'},
    },
    {
      'packages/bot-config-utils': Version.parse('3.1.4'),
      'packages/label-utils': Version.parse('1.0.1'),
      'packages/object-selector': Version.parse('1.0.2'),
      'packages/datastore-lock': Version.parse('2.0.0'),
    },
    manifestOptions
  );
}

describe('Manifest', () => {
  let github: GitHub;
  beforeEach(async () => {
    github = await GitHub.create({
      owner: 'fake-owner',
      repo: 'fake-repo',
      defaultBranch: 'main',
      token: 'fake-token',
      fetch,
    });
  });
  afterEach(() => {
    sandbox.restore();
  });

  describe('fromManifest', () => {
    it('should parse config and manifest from repository', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/config.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(8);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(8);
    });
    it('should limit manifest loading to the given path', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/config.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch,
        undefined,
        undefined,
        undefined,
        'packages/gcf-utils'
      );
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        manifest.repositoryConfig['packages/gcf-utils'].releaseType
      ).to.eql('node');
      expect(Object.keys(manifest.releasedVersions)).lengthOf(8);
    });
    it('should override release-as with the given argument', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/config.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch,
        undefined,
        undefined,
        undefined,
        'packages/gcf-utils',
        '12.34.56'
      );
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(manifest.repositoryConfig['packages/gcf-utils'].releaseAs).to.eql(
        '12.34.56'
      );
      expect(Object.keys(manifest.releasedVersions)).lengthOf(8);
    });
    it('should read the default release-type from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/root-release-type.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].releaseType).to.eql('java-yoshi');
      expect(manifest.repositoryConfig['node-package'].releaseType).to.eql(
        'node'
      );
    });
    it('should read custom pull request title patterns from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/group-pr-title-pattern.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest['groupPullRequestTitlePattern']).to.eql(
        'chore${scope}: release${component} v${version}'
      );
      expect(
        manifest.repositoryConfig['packages/cron-utils'].pullRequestTitlePattern
      ).to.eql('chore${scope}: send it v${version}');
    });

    it('should read branch-suffix from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/branch-suffix.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest['branchSuffix']).to.eql('core');
    });

    it('should read custom tag separator from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/tag-separator.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].tagSeparator).to.eql('-');
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].tagSeparator
      ).to.eql('/');
    });

    it('should read make latest from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/make-latest.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].makeLatest).to.be.true;
      expect(manifest.repositoryConfig['packages/bot-config-utils'].makeLatest)
        .to.be.false;
    });

    it('should read extra files from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/extra-files.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].extraFiles).to.eql([
        'default.txt',
        {
          type: 'json',
          path: 'path/default.json',
          jsonpath: '$.version',
        },
      ]);
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].extraFiles
      ).to.eql([
        'foo.txt',
        {
          type: 'json',
          path: 'path/bar.json',
          jsonpath: '$.version',
        },
      ]);
    });

    it('should read custom include component in tag from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/include-component-in-tag.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].includeComponentInTag).to.be.false;
      expect(
        manifest.repositoryConfig['packages/bot-config-utils']
          .includeComponentInTag
      ).to.be.true;
    });

    it('should read custom include v in tag from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/include-v-in-tag.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].includeVInTag).to.be.false;
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].includeVInTag
      ).to.be.true;
    });

    it('should read custom labels from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/labels.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest['labels']).to.deep.equal(['custom: pending']);
      expect(manifest['releaseLabels']).to.deep.equal(['custom: tagged']);
    });
    it('should read extra labels from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/extra-labels.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].extraLabels).to.deep.equal([
        'lang: java',
      ]);
      expect(manifest.repositoryConfig['node-lib'].extraLabels).to.deep.equal([
        'lang: nodejs',
      ]);
    });
    it('should read exclude paths from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/exclude-paths.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].excludePaths).to.deep.equal([
        'path-root-ignore',
      ]);
      expect(manifest.repositoryConfig['node-lib'].excludePaths).to.deep.equal([
        'path-ignore',
      ]);
    });
    it('should build simple plugins from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/plugins.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.plugins).lengthOf(2);
      expect(manifest.plugins[0]).instanceOf(NodeWorkspace);
      expect(manifest.plugins[1]).instanceOf(CargoWorkspace);
    });
    it('should build complex plugins from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/complex-plugins.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.plugins).lengthOf(1);
      expect(manifest.plugins[0]).instanceOf(LinkedVersions);
      const plugin = manifest.plugins[0] as LinkedVersions;
      expect(plugin.groupName).to.eql('grouped components');
      expect(plugin.components).to.eql(new Set(['pkg2', 'pkg3']));
    });
    it('should build maven-workspace from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/maven-workspace-plugins.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.plugins).lengthOf(1);
      expect(manifest.plugins[0]).instanceOf(MavenWorkspace);
      const plugin = manifest.plugins[0] as MavenWorkspace;
      expect(plugin.considerAllArtifacts).to.be.true;
    });
    it('should configure search depth from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/search-depth.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.releaseSearchDepth).to.eql(10);
      expect(manifest.commitSearchDepth).to.eql(50);
    });
    it('should read ignore-pull-request-overrides from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/ignore-pull-request-overrides.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.ignorePullRequestOverrides).to.be.true;
    });

    it('should read changelog host from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/changelog-host.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].changelogHost).to.eql(
        'https://example.com'
      );
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].changelogHost
      ).to.eql('https://override.example.com');
    });

    it('should read changelog type from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/changelog-type.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].changelogType).to.eql('github');
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].changelogType
      ).to.eql('default');
    });

    it('should read changelog path from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/changelog-path.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].changelogPath).to.eql(
        'docs/foo.md'
      );
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].changelogPath
      ).to.eql('docs/bar.md');
    });

    it('should read versioning type from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/versioning.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].versioning).to.eql(
        'always-bump-patch'
      );
      expect(
        manifest.repositoryConfig['packages/bot-config-utils'].versioning
      ).to.eql('default');
    });

    it('should read plugins from manifest', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/node-workspace-plugins.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.plugins).lengthOf(1);
      expect(manifest.plugins[0]).instanceOf(NodeWorkspace);
      const workspacePlugin = manifest.plugins[0] as NodeWorkspace;
      expect(workspacePlugin.updatePeerDependencies).to.be.true;
    });

    it('should throw a configuration error for a missing manifest config', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .rejects(new FileNotFoundError('.release-please-config.json'))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      await assert.rejects(async () => {
        await Manifest.fromManifest(github, github.repository.defaultBranch);
      }, ConfigurationError);
    });

    it('should throw a configuration error for a missing manifest versions file', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/config.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .rejects(new FileNotFoundError('.release-please-manifest.json'));
      await assert.rejects(async () => {
        await Manifest.fromManifest(github, github.repository.defaultBranch);
      }, ConfigurationError);
    });

    it('should throw a configuration error for a malformed manifest config', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw('{"malformed json"'))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      await assert.rejects(
        async () => {
          await Manifest.fromManifest(github, github.repository.defaultBranch);
        },
        e => {
          console.log(e);
          return e instanceof ConfigurationError && e.message.includes('parse');
        }
      );
    });

    it('should throw a configuration error for a malformed manifest config', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(fixturesPath, 'manifest/config/config.json')
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw('{"malformed json"'));
      await assert.rejects(
        async () => {
          await Manifest.fromManifest(github, github.repository.defaultBranch);
        },
        e => {
          console.log(e);
          return e instanceof ConfigurationError && e.message.includes('parse');
        }
      );
    });
    it('should consider draft-pull-requests', async () => {
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('release-please-config.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/config/draft-pull-request.json'
          )
        )
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/versions/versions.json'
          )
        );
      const manifest = await Manifest.fromManifest(
        github,
        github.repository.defaultBranch
      );
      expect(manifest.repositoryConfig['.'].draftPullRequest).to.be.true;
      expect(manifest.repositoryConfig['node-packages'].draftPullRequest).to.be
        .false;
    });
  });

  describe('fromConfig', () => {
    it('should pass strategy options to the strategy', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v1.2.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
    });
    it('should find custom release pull request title', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName:
              'release-please--branches--main--components--foobar',
            baseBranchName: 'main',
            title: 'release: 1.2.3',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v1.2.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        pullRequestTitlePattern: 'release: ${version}',
        component: 'foobar',
        includeComponentInTag: false,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
    });
    it('finds previous release without tag', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 1.2.3',
            headBranchName:
              'release-please--branches--main--components--foobar',
            baseBranchName: 'main',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v1.2.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'foobar',
        includeComponentInTag: false,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
    });
    it('finds previous release with tag', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'foobar-v1.2.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'foobar',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
    });
    it('finds manually tagged release', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'other-v3.3.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'other',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.3'
      );
    });
    it('finds legacy tags', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'other-v3.3.3',
          sha: 'abc123',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'other',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.3'
      );
    });
    it('ignores manually tagged release if commit not found', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'other-v3.3.3',
          sha: 'def234',
          url: 'http://path/to/release',
        },
      ]);
      mockTags(sandbox, github, []);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'other',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions), 'found release versions')
        .to.be.empty;
    });
    it('finds largest manually tagged release', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
        {
          sha: 'def234',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'other-v3.3.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
        {
          id: 654321,
          tagName: 'other-v3.3.2',
          sha: 'def234',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'other',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.3'
      );
    });
    it('finds largest found tagged', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
        {
          sha: 'def234',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/foobar',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release foobar 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'other-v3.3.3',
          sha: 'abc123',
        },
        {
          name: 'other-v3.3.2',
          sha: 'def234',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'other',
        includeComponentInTag: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.3'
      );
    });
    it('finds manually tagged release commit over earlier automated commit', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
        },
        {
          sha: 'def234',
          message: 'this commit should be found',
          files: [],
        },
        {
          sha: 'ghi345',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 3.3.1',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v3.3.2',
          sha: 'def234',
          url: 'http://path/to/release',
        },
        {
          id: 654321,
          tagName: 'v3.3.1',
          sha: 'ghi345',
          url: 'http://path/to/release',
        },
      ]);
      mockTags(sandbox, github, []);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.2'
      );
    });
    it('allows configuring includeVInTag', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.2.3',
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v1.2.3',
          sha: 'abc123',
          url: 'http://path/to/release',
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        includeVInTag: false,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
      expect(manifest.repositoryConfig['.'].includeVInTag).to.be.false;
    });

    it('finds latest published release', async () => {
      mockReleases(sandbox, github, []);
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 1.2.4-SNAPSHOT',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 1.2.3',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            mergeCommitOid: 'abc123',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'java',
        includeComponentInTag: false,
      });
      expect(Object.keys(manifest.releasedVersions)).lengthOf(1);
      expect(manifest.releasedVersions['.'].toString()).to.be.equal('1.2.3');
    });
    it('falls back to release without component in tag', async () => {
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
        },
        {
          sha: 'def234',
          message: 'this commit should be found',
          files: [],
        },
        {
          sha: 'ghi345',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 3.3.1',
            // fails to match legacy branch name without component
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v3.3.1',
          sha: 'ghi345',
          url: 'http://path/to/release',
        },
      ]);
      mockTags(sandbox, github, []);

      const manifest = await Manifest.fromConfig(github, 'target-branch', {
        releaseType: 'simple',
        bumpMinorPreMajor: true,
        bumpPatchForMinorPreMajor: true,
        component: 'foobar',
        includeComponentInTag: false,
      });
      expect(Object.keys(manifest.repositoryConfig)).lengthOf(1);
      expect(
        Object.keys(manifest.releasedVersions),
        'found release versions'
      ).lengthOf(1);
      expect(Object.values(manifest.releasedVersions)[0].toString()).to.eql(
        '3.3.1'
      );
    });

    it('should fail if graphQL commits API is too slow', async () => {
      // In this scenario, graphQL fails with a 502 when pulling the list of
      // recent commits. We are unable to determine the latest release and thus
      // we should abort with the underlying API error.
      const scope = nock('https://api.github.com/')
        .post('/graphql')
        .times(6) // original + 5 retries
        .reply(502);
      const sleepStub = sandbox.stub(githubModule, 'sleepInMs').resolves();
      await assert.rejects(
        async () => {
          await Manifest.fromConfig(github, 'target-branch', {
            releaseType: 'simple',
            bumpMinorPreMajor: true,
            bumpPatchForMinorPreMajor: true,
            component: 'foobar',
            includeComponentInTag: false,
          });
        },
        error => {
          return (
            error instanceof GitHubAPIError &&
            (error as GitHubAPIError).status === 502
          );
        }
      );
      scope.done();
      sinon.assert.callCount(sleepStub, 5);
    });
  });

  describe('buildPullRequests', () => {
    describe('with basic config', () => {
      beforeEach(() => {
        mockReleases(sandbox, github, [
          {
            id: 123456,
            sha: 'abc123',
            tagName: 'v1.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/v1.0.0',
          },
        ]);
        mockCommits(sandbox, github, [
          {
            sha: 'def456',
            message: 'fix: some bugfix',
            files: [],
          },
          {
            sha: 'abc123',
            message: 'chore: release 1.0.0',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release 1.0.0',
              body: '',
              labels: [],
              files: [],
              sha: 'abc123',
            },
          },
        ]);
      });

      it('should handle single package repository', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.version?.toString()).to.eql('1.0.1');
        // simple release type updates the changelog and version.txt
        assertHasUpdate(pullRequest.updates, 'CHANGELOG.md');
        assertHasUpdate(pullRequest.updates, 'version.txt');
        assertHasUpdate(pullRequest.updates, '.release-please-manifest.json');
        expect(pullRequest.headRefName).to.eql(
          'release-please--branches--main'
        );
      });

      it('should honour the manifestFile argument in Manifest.fromManifest', async () => {
        mockTags(sandbox, github, []);
        const getFileContentsStub = sandbox.stub(
          github,
          'getFileContentsOnBranch'
        );
        getFileContentsStub
          .withArgs('release-please-config.json', 'main')
          .resolves(
            buildGitHubFileContent(fixturesPath, 'manifest/config/simple.json')
          )
          .withArgs('non/default/path/manifest.json', 'main')
          .resolves(
            buildGitHubFileContent(
              fixturesPath,
              'manifest/versions/simple.json'
            )
          );
        const manifest = await Manifest.fromManifest(
          github,
          'main',
          undefined,
          'non/default/path/manifest.json'
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        assertHasUpdate(pullRequest.updates, 'non/default/path/manifest.json');
      });

      it('should create a draft pull request', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
              draftPullRequest: true,
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.draft).to.be.true;
      });

      it('should create a draft pull request manifest wide', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          },
          {
            draftPullRequest: true,
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.draft).to.be.true;
      });

      it('allows customizing pull request labels', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          },
          {
            labels: ['some-special-label'],
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.labels).to.eql(['some-special-label']);
      });

      it('allows customizing pull request title', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
              pullRequestTitlePattern: 'release: ${version}',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.title.toString()).to.eql('release: 1.0.1');
      });

      it('allows customizing pull request header', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
              pullRequestHeader: 'No beep boop for you',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.body.header.toString()).to.eql(
          'No beep boop for you'
        );
      });

      it('allows customizing pull request footer', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
              pullRequestFooter: 'No reminder for you',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.body.footer.toString()).to.eql(
          'No reminder for you'
        );
      });
    });

    it('should find the component from config', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/repo/node/pkg1/package.json'
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.0.1');
      expect(pullRequest.headRefName).to.eql(
        'release-please--branches--main--components--pkg1'
      );
    });

    describe('with multiple packages', () => {
      beforeEach(() => {
        mockReleases(sandbox, github, [
          {
            id: 123456,
            sha: 'abc123',
            tagName: 'pkg1-v1.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
          },
          {
            id: 654321,
            sha: 'def234',
            tagName: 'pkg2-v0.2.3',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
          },
        ]);
        mockCommits(sandbox, github, [
          {
            sha: 'aaaaaa',
            message: 'fix: some bugfix',
            files: ['path/a/foo'],
          },
          {
            sha: 'abc123',
            message: 'chore: release main',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release main',
              body: '',
              labels: [],
              files: [],
              sha: 'abc123',
            },
          },
          {
            sha: 'bbbbbb',
            message: 'fix: some bugfix',
            files: ['path/b/foo'],
          },
          {
            sha: 'cccccc',
            message: 'fix: some bugfix',
            files: ['path/a/foo'],
          },
          {
            sha: 'def234',
            message: 'chore: release main',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release main',
              body: '',
              labels: [],
              files: [],
              sha: 'def234',
            },
          },
        ]);
      });
      it('should handle multiple package repository', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'simple',
              component: 'pkg1',
            },
            'path/b': {
              releaseType: 'simple',
              component: 'pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        expect(pullRequests[0].labels).to.eql(['autorelease: pending']);
        snapshot(dateSafe(pullRequests[0].body.toString()));
      });

      it('should handle pull request header/footer with multiple packages', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'simple',
              component: 'pkg1',
              pullRequestHeader: 'Header from pkg1',
            },
            'path/b': {
              releaseType: 'simple',
              component: 'pkg2',
              pullRequestHeader: 'Header from pkg2',
              pullRequestFooter: 'Footer from pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.body.header.toString()).to.eql('Header from pkg1');
        expect(pullRequest.body.footer.toString()).to.eql('Footer from pkg2');
      });
      describe('with branch-suffix', () => {
        const buildManifest = (
          options: Record<string, unknown>,
          pathBConfig: Record<string, unknown> = {}
        ) =>
          new Manifest(
            github,
            'main',
            {
              'path/a': {
                releaseType: 'simple',
                component: 'pkg1',
              },
              'path/b': {
                releaseType: 'simple',
                component: 'pkg2',
                ...pathBConfig,
              },
            },
            {
              'path/a': Version.parse('1.0.0'),
              'path/b': Version.parse('0.2.3'),
            },
            options
          );

        it('uses the default branch without branch-suffix', async () => {
          const pullRequests = await buildManifest({}).buildPullRequests();
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main'
          );
        });

        it('uses the suffixed branch with branch-suffix', async () => {
          const pullRequests = await buildManifest({
            branchSuffix: 'core',
          }).buildPullRequests();
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main--suffix--core'
          );
        });

        it('cleans an unsafe branch-suffix', async () => {
          const pullRequests = await buildManifest({
            branchSuffix: 'my group/a--b',
          }).buildPullRequests();
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main--suffix--my-group-a-b'
          );
        });

        it('ignores an empty branch-suffix', async () => {
          const pullRequests = await buildManifest({
            branchSuffix: '',
          }).buildPullRequests();
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main'
          );
        });

        it('ignores a whitespace-only branch-suffix', async () => {
          const pullRequests = await buildManifest({
            branchSuffix: '  ',
          }).buildPullRequests();
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main'
          );
        });

        it('ignores branch-suffix with separate-pull-requests', async () => {
          const pullRequests = await buildManifest({
            branchSuffix: 'core',
            separatePullRequests: true,
          }).buildPullRequests();
          expect(pullRequests.map(pr => pr.headRefName).sort()).to.eql([
            'release-please--branches--main--components--pkg1',
            'release-please--branches--main--components--pkg2',
          ]);
        });

        it('keeps a component branch for a package with its own separate-pull-requests', async () => {
          const pullRequests = await buildManifest(
            {branchSuffix: 'core'},
            {separatePullRequests: true}
          ).buildPullRequests();
          expect(pullRequests.map(pr => pr.headRefName).sort()).to.eql([
            'release-please--branches--main--components--pkg2',
            'release-please--branches--main--suffix--core',
          ]);
        });

        it('uses the suffixed branch with a workspace plugin', async () => {
          // Stands in for a workspace plugin, which merges with its own Merge
          // and no branch name (src/plugins/workspace.ts). This checks that the
          // manifest's Merge runs after the plugin and sets the final branch;
          // it does not exercise the real plugin's output.
          const mockPlugin = sandbox.createStubInstance(NodeWorkspace);
          mockPlugin.preconfigure.returnsArg(0);
          mockPlugin.processCommits.returnsArg(0);
          mockPlugin.run.callsFake(
            (candidates: CandidateReleasePullRequest[]) =>
              new Merge(github, 'main', {}).run(candidates)
          );
          sandbox
            .stub(pluginFactory, 'buildPlugin')
            .withArgs(sinon.match.has('type', 'node-workspace'))
            .returns(mockPlugin);
          const pullRequests = await buildManifest({
            branchSuffix: 'core',
            plugins: ['node-workspace'],
          }).buildPullRequests();
          sinon.assert.calledOnce(mockPlugin.run);
          expect(pullRequests).lengthOf(1);
          expect(pullRequests[0].headRefName).to.eql(
            'release-please--branches--main--suffix--core'
          );
        });
      });
    });

    it('should allow creating multiple pull requests', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 654321,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release 0.2.3',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg2',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 0.2.3',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(2);
      snapshot(dateSafe(pullRequests[0].body.toString()));
      snapshot(dateSafe(pullRequests[1].body.toString()));
    });

    describe('Go v2 subdirectories (GoLibrarian)', () => {
      it('should handle Go v2 subdirectories sharing the tag component name without collisions', async () => {
        mockReleases(sandbox, github, [
          {
            id: 111,
            sha: 'sha-v1',
            tagName: 'pubsub/v1.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pubsub/v1.0.0',
          },
          {
            id: 222,
            sha: 'sha-v2',
            tagName: 'pubsub/v2.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pubsub/v2.0.0',
          },
        ]);
        mockCommits(sandbox, github, [
          {
            sha: 'commit-v1-fix',
            message: 'fix: a bugfix in v1',
            files: ['pubsub/file.go'],
          },
          {
            sha: 'sha-v1',
            message: 'chore: release pubsub v1.0.0',
            files: [],
            pullRequest: {
              headBranchName:
                'release-please--branches--main--components--pubsub',
              baseBranchName: 'main',
              number: 111,
              title: 'chore: release pubsub v1.0.0',
              body: '',
              labels: [],
              files: [],
              sha: 'sha-v1',
            },
          },
          {
            sha: 'commit-v2-fix',
            message: 'feat: a new feature in v2',
            files: ['pubsub/v2/file.go'],
          },
          {
            sha: 'sha-v2',
            message: 'chore: release pubsub v2.0.0',
            files: [],
            pullRequest: {
              headBranchName:
                'release-please--branches--main--components--pubsub-v2',
              baseBranchName: 'main',
              number: 222,
              title: 'chore: release pubsub v2.0.0',
              body: '',
              labels: [],
              files: [],
              sha: 'sha-v2',
            },
          },
        ]);

        const manifest = new Manifest(
          github,
          'main',
          {
            pubsub: {
              releaseType: 'go-librarian',
              component: 'pubsub',
              tagSeparator: '/',
              excludePaths: ['pubsub/v2'],
            },
            'pubsub/v2': {
              releaseType: 'go-librarian',
              component: 'pubsub/v2',
              tagSeparator: '/',
            },
          },
          {
            pubsub: Version.parse('1.0.0'),
            'pubsub/v2': Version.parse('2.0.0'),
          },
          {
            separatePullRequests: true,
          }
        );

        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(2);

        // Find the PR for pubsub v1
        const prV1 = pullRequests.find(pr =>
          pr.headRefName.endsWith('--pubsub')
        );
        expect(prV1).to.not.be.undefined;
        expect(prV1!.version?.toString()).to.eql('1.0.1');

        // Find the PR for pubsub v2
        const prV2 = pullRequests.find(pr =>
          pr.headRefName.endsWith('--pubsub-v2')
        );
        expect(prV2).to.not.be.undefined;
        expect(prV2!.version?.toString()).to.eql('2.1.0');
      });
    });

    it('should allow forcing release-as on a single component', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 654321,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release 0.2.3',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg2',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 0.2.3',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const config = {
        'separate-pull-requests': true,
        packages: {
          'path/a': {
            'release-type': 'simple',
            component: 'pkg1',
          },
          'path/b': {
            'release-type': 'simple',
            component: 'pkg2',
            'release-as': '3.3.3',
          },
        },
      };
      const versions = {
        'path/a': '1.0.0',
        'path/b': '0.2.3',
      };
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(config)))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(versions)));
      const manifest = await Manifest.fromManifest(github, 'main');
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(2);
      expect(pullRequests[0].version?.toString()).to.eql('1.0.1');
      expect(pullRequests[1].version?.toString()).to.eql('3.3.3');
    });

    it('should allow forcing release-as on entire manifest', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 654321,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release 0.2.3',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg2',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 0.2.3',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const config = {
        'release-as': '3.3.3',
        'separate-pull-requests': true,
        packages: {
          'path/a': {
            'release-type': 'simple',
            component: 'pkg1',
          },
          'path/b': {
            'release-type': 'simple',
            component: 'pkg2',
          },
        },
      };
      const versions = {
        'path/a': '1.0.0',
        'path/b': '0.2.3',
      };
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(config)))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(versions)));
      const manifest = await Manifest.fromManifest(github, 'main');
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(2);
      expect(pullRequests[0].version?.toString()).to.eql('3.3.3');
      expect(pullRequests[1].version?.toString()).to.eql('3.3.3');
    });

    it('should allow specifying a bootstrap sha', async () => {
      mockReleases(sandbox, github, []);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix 1',
          files: ['path/a/foo'],
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix 2',
          files: ['path/a/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'dddddd',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
      ]);
      mockTags(sandbox, github, []);
      const config = {
        'bootstrap-sha': 'cccccc',
        'separate-pull-requests': true,
        packages: {
          'path/a': {
            'release-type': 'simple',
            component: 'pkg1',
          },
          'path/b': {
            'release-type': 'simple',
            component: 'pkg2',
          },
        },
      };
      const versions = {
        'path/a': '0.0.0',
        'path/b': '0.0.0',
      };
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(config)))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(versions)));
      const manifest = await Manifest.fromManifest(github, 'main');
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].version?.toString()).to.eql('1.0.0');
    });

    it('should allow specifying a last release sha', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 654321,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release 0.2.3',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg2',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 0.2.3',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      mockTags(sandbox, github, []);
      const config = {
        'last-release-sha': 'bbbbbb',
        'separate-pull-requests': true,
        packages: {
          'path/a': {
            'release-type': 'simple',
            component: 'pkg1',
          },
          'path/b': {
            'release-type': 'simple',
            component: 'pkg2',
          },
        },
      };
      const versions = {
        'path/a': '0.0.0',
        'path/b': '0.0.0',
      };
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(config)))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(versions)));
      const manifest = await Manifest.fromManifest(github, 'main');
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].version?.toString()).to.eql('1.0.0');
    });

    it('should allow customizing pull request title with root package with SPACE in component', async () => {
      mockReleases(sandbox, github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 2,
          sha: 'abc123',
          tagName: 'root-v1.2.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/root-v1.2.0',
        },
        {
          id: 3,
          sha: 'def234',
          tagName: 'pkg1-v1.0.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.1',
        },
        {
          id: 4,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
        },
        {
          id: 5,
          sha: 'def234',
          tagName: 'root-v1.2.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/root-v1.2.1',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release v1.2.1',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.1',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            component: 'root',
          },
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
          },
        },
        {
          '.': Version.parse('1.2.1'),
          'path/a': Version.parse('1.0.1'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          groupPullRequestTitlePattern:
            'chore${scope}: release${component} v${version}',
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.title.toString()).to.eql(
        'chore(main): release root v1.2.2'
      );
      snapshot(dateSafe(pullRequest.body.toString()));
    });

    it('should allow customizing pull request title with root package without SPACE in component', async () => {
      mockReleases(sandbox, github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 2,
          sha: 'abc123',
          tagName: 'root-v1.2.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/root-v1.2.0',
        },
        {
          id: 3,
          sha: 'def234',
          tagName: 'pkg1-v1.0.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.1',
        },
        {
          id: 4,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
        },
        {
          id: 5,
          sha: 'def234',
          tagName: 'root-v1.2.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/root-v1.2.1',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release v1.2.1',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.1',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            component: 'root',
            componentNoSpace: true,
          },
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
            componentNoSpace: true,
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
            componentNoSpace: true,
          },
        },
        {
          '.': Version.parse('1.2.1'),
          'path/a': Version.parse('1.0.1'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          groupPullRequestTitlePattern:
            'chore${scope}: release ${component} v${version}',
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.title.toString()).to.eql(
        'chore(main): release root v1.2.2'
      );
      snapshot(dateSafe(pullRequest.body.toString()));
    });

    it('should allow customizing pull request title without root package with space', async () => {
      mockReleases(sandbox, github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 2,
          sha: 'def234',
          tagName: 'pkg1-v1.0.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.1',
        },
        {
          id: 3,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release v1.2.1',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.1',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.1'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          groupPullRequestTitlePattern:
            'chore${scope}: release${component} v${version}',
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].title.toString()).to.eql('chore(main): release v');
    });

    it('should allow customizing pull request title without root package without space', async () => {
      mockReleases(sandbox, github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'pkg1-v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
        },
        {
          id: 2,
          sha: 'def234',
          tagName: 'pkg1-v1.0.1',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.1',
        },
        {
          id: 3,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release v1.2.1',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release v1.2.1',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
            componentNoSpace: true,
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
            componentNoSpace: true,
          },
        },
        {
          'path/a': Version.parse('1.0.1'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          groupPullRequestTitlePattern:
            'chore${scope}: release ${component} v${version}',
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].title.toString()).to.eql('chore(main): release v');
    });

    it('should read latest version from manifest if no release tag found', async () => {
      mockReleases(sandbox, github, []);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
      ]);
      mockTags(sandbox, github, []);
      const config = {
        packages: {
          'path/a': {
            'release-type': 'simple',
            component: 'pkg1',
          },
          'path/b': {
            'release-type': 'simple',
            component: 'pkg2',
          },
        },
      };
      const versions = {
        'path/a': '1.2.3',
        'path/b': '2.3.4',
      };
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('release-please-config.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(config)))
        .withArgs('.release-please-manifest.json', 'main')
        .resolves(buildGitHubFileRaw(JSON.stringify(versions)));
      const manifest = await Manifest.fromManifest(github, 'main');
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].body.releaseData).lengthOf(1);
      expect(pullRequests[0].body.releaseData[0].component).to.eql('pkg1');
      expect(pullRequests[0].body.releaseData[0].version?.toString()).to.eql(
        '1.2.4'
      );
    });

    it('should not update manifest if unpublished version is created', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          tagName: 'v1.2.3',
          sha: 'def234',
          url: 'http://path/to/release',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'abc123',
          message: 'some commit message',
          files: [],
          pullRequest: {
            title: 'chore: release 1.2.3',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            body: '',
            labels: [],
            files: [],
          },
        },
      ]);

      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'java',
          },
        },
        {
          '.': Version.parse('1.2.3'),
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.2.4-SNAPSHOT');
      // simple release type updates the changelog and version.txt
      assertNoHasUpdate(pullRequest.updates, 'CHANGELOG.md');
      assertNoHasUpdate(pullRequest.updates, '.release-please-manifest.json');
      expect(pullRequest.headRefName).to.eql('release-please--branches--main');
    });

    describe('without commits', () => {
      beforeEach(() => {
        mockReleases(sandbox, github, [
          {
            id: 123456,
            sha: 'abc123',
            tagName: 'v1.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/v1.0.0',
          },
        ]);
        mockCommits(sandbox, github, []);
      });
      it('should ignore by default', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'simple',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(0);
      });

      it('should delegate to strategies', async () => {
        const getFileContentsStub = sandbox.stub(
          github,
          'getFileContentsOnBranch'
        );
        getFileContentsStub
          .withArgs('versions.txt', 'main')
          .resolves(
            buildGitHubFileContent(
              fixturesPath,
              'strategies/java-yoshi/versions-released.txt'
            )
          );
        sandbox.stub(github, 'findFilesByFilenameAndRef').resolves([]);
        const manifest = new Manifest(
          github,
          'main',
          {
            '.': {
              releaseType: 'java-yoshi',
            },
          },
          {
            '.': Version.parse('1.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(1);
        const pullRequest = pullRequests[0];
        expect(pullRequest.version?.toString()).to.eql('1.0.1-SNAPSHOT');
        expect(pullRequest.headRefName).to.eql(
          'release-please--branches--main'
        );
      });
    });

    it('should handle extra files', async () => {
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, []);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: a bugfix',
          files: ['foo', 'pkg.properties'],
        },
        {
          sha: 'bbbbbb',
          message: 'fix: b bugfix',
          files: ['pkg/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: c bugfix',
          files: ['pkg/c/foo'],
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            component: 'a',
            extraFiles: ['root.properties'],
          },
          'pkg/b': {
            releaseType: 'simple',
            component: 'b',
            extraFiles: ['pkg.properties', 'src/version', '/bbb.properties'],
            skipGithubRelease: true,
          },
          'pkg/c': {
            releaseType: 'simple',
            component: 'c',
            extraFiles: ['/pkg/pkg-c.properties', 'ccc.properties'],
            skipGithubRelease: true,
          },
        },
        {
          '.': Version.parse('1.1.0'),
          'pkg/b': Version.parse('1.0.0'),
          'pkg/c': Version.parse('1.0.1'),
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].updates).to.be.an('array');
      expect(pullRequests[0].updates.map(update => update.path))
        .to.include.members([
          'root.properties',
          'bbb.properties',
          'pkg/pkg-c.properties',
          'pkg/b/pkg.properties',
          'pkg/b/src/version',
          'pkg/c/ccc.properties',
        ])
        .but.not.include.oneOf([
          'pkg/b/bbb.properties', // should be at root
          'pkg/c/pkg-c.properties', // should be up one level
        ]);
    });

    it('should allow overriding commit message', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
          pullRequest: {
            headBranchName: 'fix-1',
            baseBranchName: 'main',
            number: 123,
            title: 'fix: some bugfix',
            body: 'BEGIN_COMMIT_OVERRIDE\nfix: real fix message\nEND_COMMIT_OVERRIDE',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        },
        {
          draftPullRequest: true,
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      safeSnapshot(pullRequest.body.toString());
    });

    it('should ignore a commit message override when configured', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/v1.0.0',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
          pullRequest: {
            headBranchName: 'fix-1',
            baseBranchName: 'main',
            number: 123,
            title: 'fix: some bugfix',
            body: 'BEGIN_COMMIT_OVERRIDE\nfix: real fix message\n\nRelease-As: 3.0.0\nEND_COMMIT_OVERRIDE',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        },
        {
          ignorePullRequestOverrides: true,
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.0.1');
      expect(pullRequest.body.toString()).to.include('some bugfix');
      expect(pullRequest.body.toString()).to.not.include('real fix message');
    });

    describe('with plugins', () => {
      beforeEach(() => {
        mockReleases(sandbox, github, [
          {
            id: 123456,
            sha: 'abc123',
            tagName: 'pkg1-v1.0.0',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg1-v1.0.0',
          },
          {
            id: 654321,
            sha: 'def234',
            tagName: 'pkg2-v0.2.3',
            url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v1.0.0',
          },
        ]);
        mockCommits(sandbox, github, [
          {
            sha: 'aaaaaa',
            message: 'fix: some bugfix\nfix:another fix',
            files: ['path/a/foo'],
          },
          {
            sha: 'abc123',
            message: 'chore: release 1.0.0',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main/components/pkg1',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release 1.0.0',
              body: '',
              labels: [],
              files: [],
              sha: 'abc123',
            },
          },
          {
            sha: 'bbbbbb',
            message: 'fix: some bugfix',
            files: ['path/b/foo'],
          },
          {
            sha: 'cccccc',
            message: 'fix: some bugfix',
            files: ['path/a/foo'],
          },
          {
            sha: 'def234',
            message: 'chore: release 0.2.3',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main/components/pkg2',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release 0.2.3',
              body: '',
              labels: [],
              files: [],
              sha: 'def234',
            },
          },
        ]);
      });

      it('should load and run a single plugins', async () => {
        const mockPlugin = sandbox.createStubInstance(NodeWorkspace);
        mockPlugin.run.returnsArg(0);
        mockPlugin.preconfigure.returnsArg(0);
        mockPlugin.processCommits.returnsArg(0);
        sandbox
          .stub(pluginFactory, 'buildPlugin')
          .withArgs(sinon.match.has('type', 'node-workspace'))
          .returns(mockPlugin);
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
              packageName: 'pkg1',
            },
            'path/b': {
              releaseType: 'node',
              component: 'pkg2',
              packageName: 'pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          },
          {
            separatePullRequests: true,
            plugins: ['node-workspace'],
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).not.empty;
        sinon.assert.calledOnce(mockPlugin.run);
      });

      it('should load and run multiple plugins', async () => {
        const mockPlugin = sandbox.createStubInstance(NodeWorkspace);
        mockPlugin.run.returnsArg(0);
        mockPlugin.preconfigure.returnsArg(0);
        mockPlugin.processCommits.returnsArg(0);
        const mockPlugin2 = sandbox.createStubInstance(CargoWorkspace);
        mockPlugin2.run.returnsArg(0);
        mockPlugin2.preconfigure.returnsArg(0);
        mockPlugin2.processCommits.returnsArg(0);
        sandbox
          .stub(pluginFactory, 'buildPlugin')
          .withArgs(sinon.match.has('type', 'node-workspace'))
          .returns(mockPlugin)
          .withArgs(sinon.match.has('type', 'cargo-workspace'))
          .returns(mockPlugin2);
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
              packageName: '@foo/pkg1',
            },
            'path/b': {
              releaseType: 'node',
              component: 'pkg2',
              packageName: '@foo/pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          },
          {
            separatePullRequests: true,
            plugins: ['node-workspace', 'cargo-workspace'],
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).not.empty;
        sinon.assert.calledOnce(mockPlugin.run);
        sinon.assert.calledOnce(mockPlugin2.run);
      });

      it('should apply plugin hook "processCommits"', async () => {
        const spyPlugin = sinon.spy(new SentenceCase(github, 'main', {}));
        sandbox
          .stub(pluginFactory, 'buildPlugin')
          .withArgs(sinon.match.has('type', 'sentence-case'))
          // TS compiler is having issues with sinon.spy.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .returns(spyPlugin as any as InstanceType<typeof SentenceCase>);
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
              packageName: 'pkg1',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
          },
          {
            plugins: ['sentence-case'],
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).not.empty;
        // This assertion verifies that conventional commit parsing
        // was applied before calling the processCommits plugin hook:
        sinon.assert.calledWith(spyPlugin.processCommits, [
          {
            sha: 'aaaaaa',
            message: 'fix: Another fix',
            files: ['path/a/foo'],
            pullRequest: undefined,
            type: 'fix',
            scope: null,
            bareMessage: 'Another fix',
            notes: [],
            references: [],
            breaking: false,
            author: undefined,
          },
          {
            sha: 'aaaaaa',
            message: 'fix: Some bugfix',
            files: ['path/a/foo'],
            pullRequest: undefined,
            type: 'fix',
            scope: null,
            bareMessage: 'Some bugfix',
            notes: [],
            references: [],
            breaking: false,
            author: undefined,
          },
        ]);
      });
    });

    it('should include commit author info', async () => {
      const spyPlugin = sinon.spy(new SentenceCase(github, 'main', {}));
      sandbox
        .stub(pluginFactory, 'buildPlugin')
        .withArgs(sinon.match.has('type', 'sentence-case'))
        // TS compiler is having issues with sinon.spy.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .returns(spyPlugin as any as InstanceType<typeof SentenceCase>);
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'v1.0.0',
          sha: 'abc123',
        },
      ]);
      const commitsStub = mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
          author: {
            name: 'Foo',
            email: 'foo@example.com',
            username: 'foo',
          },
        },
        {
          sha: 'deadbeef',
          message: 'feat: added thing',
          files: [],
          author: {
            name: 'Bar',
            email: 'bar@example.com',
            username: 'bar',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            includeCommitAuthors: true,
          },
        },
        {
          '.': Version.parse('1.0.0'),
        },
        {
          commitSearchDepth: 2,
          plugins: ['sentence-case'],
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).not.empty;
      sinon.assert.calledOnceWithMatch(
        commitsStub,
        'main',
        sinon.match.has('maxResults', 2)
      );
      sinon.assert.calledWith(spyPlugin.processCommits, [
        {
          sha: 'def456',
          message: 'fix: Some bugfix',
          files: [],
          pullRequest: undefined,
          type: 'fix',
          scope: null,
          bareMessage: 'Some bugfix',
          notes: [],
          references: [],
          breaking: false,
          author: {name: 'Foo', email: 'foo@example.com', username: 'foo'},
        },
        {
          sha: 'deadbeef',
          message: 'feat: Added thing',
          files: [],
          pullRequest: undefined,
          type: 'feat',
          scope: null,
          bareMessage: 'Added thing',
          notes: [],
          references: [],
          breaking: false,
          author: {name: 'Bar', email: 'bar@example.com', username: 'bar'},
        },
      ]);
    });

    it('should fallback to tagged version', async () => {
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'pkg1-v1.0.0',
          sha: 'abc123',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/repo/node/pkg1/package.json'
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.0.1');
      expect(pullRequest.headRefName).to.eql(
        'release-please--branches--main--components--pkg1'
      );
    });

    it('should handle mixing componentless configs', async () => {
      mockReleases(sandbox, github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'v1.0.0',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/v1.0.0',
        },
        {
          id: 654321,
          sha: 'def234',
          tagName: 'pkg2-v0.2.3',
          url: 'https://github.com/fake-owner/fake-repo/releases/tag/pkg2-v0.2.3',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'aaaaaa',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'abc123',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release main',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
        {
          sha: 'bbbbbb',
          message: 'fix: some bugfix',
          files: ['path/b/foo'],
        },
        {
          sha: 'cccccc',
          message: 'fix: some bugfix',
          files: ['path/a/foo'],
        },
        {
          sha: 'def234',
          message: 'chore: release main',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release main',
            body: '',
            labels: [],
            files: [],
            sha: 'def234',
          },
        },
      ]);
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
            includeComponentInTag: false,
          },
          'path/b': {
            releaseType: 'simple',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        }
      );
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      expect(pullRequests[0].labels).to.eql(['autorelease: pending']);
      snapshot(dateSafe(pullRequests[0].body.toString()));
    });

    it('should allow customizing release-search-depth', async () => {
      const releaseStub = mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'pkg1-v1.0.0',
          sha: 'abc123',
        },
      ]);
      mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/repo/node/pkg1/package.json'
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        },
        {
          releaseSearchDepth: 1,
        }
      );
      expect(manifest.releaseSearchDepth).to.eql(1);
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.0.1');
      expect(pullRequest.headRefName).to.eql(
        'release-please--branches--main--components--pkg1'
      );
      sinon.assert.calledOnceWithMatch(
        releaseStub,
        sinon.match.has('maxResults', 1)
      );
    });

    it('should allow customizing commit-search-depth', async () => {
      mockReleases(sandbox, github, []);
      mockTags(sandbox, github, [
        {
          name: 'pkg1-v1.0.0',
          sha: 'abc123',
        },
      ]);
      const commitsStub = mockCommits(sandbox, github, [
        {
          sha: 'def456',
          message: 'fix: some bugfix',
          files: [],
        },
        {
          sha: 'abc123',
          message: 'chore: release 1.0.0',
          files: [],
          pullRequest: {
            headBranchName: 'release-please/branches/main/components/pkg1',
            baseBranchName: 'main',
            number: 123,
            title: 'chore: release 1.0.0',
            body: '',
            labels: [],
            files: [],
            sha: 'abc123',
          },
        },
      ]);
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileContent(
            fixturesPath,
            'manifest/repo/node/pkg1/package.json'
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.0.0'),
        },
        {
          commitSearchDepth: 1,
        }
      );
      expect(manifest.commitSearchDepth).to.eql(1);
      const pullRequests = await manifest.buildPullRequests();
      expect(pullRequests).lengthOf(1);
      const pullRequest = pullRequests[0];
      expect(pullRequest.version?.toString()).to.eql('1.0.1');
      expect(pullRequest.headRefName).to.eql(
        'release-please--branches--main--components--pkg1'
      );
      sinon.assert.calledOnceWithMatch(
        commitsStub,
        'main',
        sinon.match.has('maxResults', 1)
      );
    });

    describe('with multiple components', () => {
      beforeEach(() => {
        mockReleases(sandbox, github, []);
        mockTags(sandbox, github, [
          {
            name: 'b-v1.0.0',
            sha: 'abc123',
          },
          {
            name: 'c-v2.0.0',
            sha: 'abc123',
          },
          {
            name: 'd-v3.0.0',
            sha: 'abc123',
          },
        ]);
        mockCommits(sandbox, github, [
          {
            sha: 'def456',
            message: 'fix: some bugfix',
            files: ['pkg/b/foo.txt', 'pkg/c/foo.txt', 'pkg/d/foo.txt'],
          },
          {
            sha: 'abc123',
            message: 'chore: release main',
            files: [],
            pullRequest: {
              headBranchName: 'release-please/branches/main/components/pkg1',
              baseBranchName: 'main',
              number: 123,
              title: 'chore: release main',
              body: '',
              labels: [],
              files: [],
              sha: 'abc123',
            },
          },
        ]);
        const getFileContentsStub = sandbox.stub(
          github,
          'getFileContentsOnBranch'
        );
        getFileContentsStub
          .withArgs('package.json', 'main')
          .resolves(
            buildGitHubFileContent(
              fixturesPath,
              'manifest/repo/node/pkg1/package.json'
            )
          );
      });

      it('should allow configuring separate pull requests', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            'pkg/b': {
              releaseType: 'simple',
              component: 'b',
            },
            'pkg/c': {
              releaseType: 'simple',
              component: 'c',
            },
            'pkg/d': {
              releaseType: 'simple',
              component: 'd',
            },
          },
          {
            'pkg/b': Version.parse('1.0.0'),
            'pkg/c': Version.parse('2.0.0'),
            'pkg/d': Version.parse('3.0.0'),
          },
          {
            separatePullRequests: true,
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(3);
        const pullRequestB = pullRequests[0];
        expect(pullRequestB.headRefName).to.eql(
          'release-please--branches--main--components--b'
        );
        const pullRequestC = pullRequests[1];
        expect(pullRequestC.headRefName).to.eql(
          'release-please--branches--main--components--c'
        );
        const pullRequestD = pullRequests[2];
        expect(pullRequestD.headRefName).to.eql(
          'release-please--branches--main--components--d'
        );
      });

      it('should allow configuring individual separate pull requests', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            'pkg/b': {
              releaseType: 'simple',
              component: 'b',
            },
            'pkg/c': {
              releaseType: 'simple',
              component: 'c',
            },
            'pkg/d': {
              releaseType: 'simple',
              component: 'd',
              separatePullRequests: true,
            },
          },
          {
            'pkg/b': Version.parse('1.0.0'),
            'pkg/c': Version.parse('2.0.0'),
            'pkg/d': Version.parse('3.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(2);
        const pullRequest = pullRequests[0];
        expect(pullRequest.headRefName).to.eql(
          'release-please--branches--main'
        );
        const mainPullRequest = pullRequests[1];
        expect(mainPullRequest.headRefName).to.eql(
          'release-please--branches--main--components--d'
        );
      });

      it('should allow configuring individual separate pull requests with includeComponentInTag = false', async () => {
        const manifest = new Manifest(
          github,
          'main',
          {
            'pkg/b': {
              releaseType: 'simple',
              component: 'b',
            },
            'pkg/c': {
              releaseType: 'simple',
              component: 'c',
            },
            'pkg/d': {
              releaseType: 'simple',
              component: 'd',
              separatePullRequests: true,
              includeComponentInTag: false,
            },
          },
          {
            'pkg/b': Version.parse('1.0.0'),
            'pkg/c': Version.parse('2.0.0'),
            'pkg/d': Version.parse('3.0.0'),
          }
        );
        const pullRequests = await manifest.buildPullRequests();
        expect(pullRequests).lengthOf(2);
        const pullRequest = pullRequests[0];
        expect(pullRequest.headRefName).to.eql(
          'release-please--branches--main'
        );
        const mainPullRequest = pullRequests[1];
        expect(mainPullRequest.headRefName).to.eql(
          'release-please--branches--main--components--d'
        );
      });
    });
  });

  describe('createPullRequests', () => {
    it('handles no pull requests', async () => {
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([]);
      const pullRequests = await manifest.createPullRequests();
      expect(pullRequests).to.be.empty;
    });

    it('handles a single pull request', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(github, []);
      sandbox
        .stub((github as any).gitHubApi, 'getPullRequest')
        .withArgs(22)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequests = await manifest.createPullRequests();
      expect(pullRequests).lengthOf(1);
    });

    it('handles a multiple pull requests', async () => {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'))
        .withArgs('pkg2/README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content-2'));
      mockPullRequests(github, []);
      sandbox
        .stub((github as any).gitHubApi, 'getPullRequest')
        .withArgs(123)
        .resolves({
          number: 123,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        })
        .withArgs(124)
        .resolves({
          number: 124,
          title: 'pr title2',
          body: 'pr body2',
          headBranchName: 'release-please/branches/main2',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      sandbox
        .stub(github, 'createPullRequest')
        .withArgs(
          sinon.match.has('headBranchName', 'release-please/branches/main'),
          'main',
          sinon.match.string,
          sinon.match.array,
          sinon.match({fork: false, draft: false})
        )
        .resolves({
          number: 123,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        })
        .withArgs(
          sinon.match.has('headBranchName', 'release-please/branches/main2'),
          'main',
          sinon.match.string,
          sinon.match.array,
          sinon.match({fork: false, draft: false})
        )
        .resolves({
          number: 124,
          title: 'pr title2',
          body: 'pr body2',
          headBranchName: 'release-please/branches/main2',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes 2',
            },
          ]),
          updates: [
            {
              path: 'pkg2/README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content 2'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main2',
          draft: false,
        },
      ]);
      const pullRequests = await manifest.createPullRequests();
      expect(pullRequests.map(pullRequest => pullRequest!.number)).to.eql([
        123, 124,
      ]);
    });

    it('handles signoff users', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(github, []);
      sandbox
        .stub((github as any).gitHubApi, 'getPullRequest')
        .withArgs(22)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
          signoff: 'Alice <alice@example.com>',
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(1);
    });

    it('handles fork = true', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(github, []);
      sandbox
        .stub((github as any).gitHubApi, 'getPullRequest')
        .withArgs(22)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
          fork: true,
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(1);
    });

    it('updates an existing pull request', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(
        github,
        [
          {
            number: 22,
            title: 'pr title1',
            body: new PullRequestBody([]).toString(),
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: ['autorelease: pending'],
            files: [],
          },
        ],
        []
      );
      sandbox
        .stub(github, 'updatePullRequest')
        .withArgs(22, sinon.match.any, sinon.match.any, sinon.match.any)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(1);
    });

    it('updates an existing pull request on the suffixed branch', async () => {
      mockPullRequests(
        github,
        [
          {
            number: 22,
            title: 'pr title1',
            body: new PullRequestBody([]).toString(),
            headBranchName: 'release-please--branches--main--suffix--core',
            baseBranchName: 'main',
            labels: ['autorelease: pending'],
            files: [],
          },
        ],
        []
      );
      const updateStub = sandbox.stub(github, 'updatePullRequest').resolves({
        number: 22,
        title: 'pr title1',
        body: 'pr body1',
        headBranchName: 'release-please--branches--main--suffix--core',
        baseBranchName: 'main',
        labels: [],
        files: [],
      });
      const createStub = sandbox.stub(github, 'createPullRequest');
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'simple',
            component: 'pkg1',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
        },
        {
          branchSuffix: 'core',
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([{notes: 'Some release notes'}]),
          updates: [],
          labels: ['autorelease: pending'],
          headRefName: 'release-please--branches--main--suffix--core',
          draft: false,
        },
      ]);
      const pullRequests = await manifest.createPullRequests();
      expect(pullRequests).lengthOf(1);
      sinon.assert.calledOnce(updateStub);
      expect(updateStub.firstCall.args[0]).to.eql(22);
      sinon.assert.notCalled(createStub);
    });

    for (const {title, labelsA, labelsB, expectCreated} of [
      {
        title:
          "is not blocked by another manifest's merged pull request with its own label",
        labelsA: ['autorelease: pending', 'release-group: a'],
        labelsB: ['autorelease: pending', 'release-group: b'],
        expectCreated: true,
      },
      {
        title:
          "is blocked by another manifest's merged pull request when labels are shared",
        labelsA: ['autorelease: pending'],
        labelsB: ['autorelease: pending'],
        expectCreated: false,
      },
    ]) {
      it(title, async () => {
        mockPullRequests(
          github,
          [],
          [
            {
              headBranchName: 'release-please--branches--main--suffix--b',
              baseBranchName: 'main',
              number: 99,
              title: 'chore: release main',
              body: pullRequestBody('release-notes/multiple.txt'),
              labels: labelsB,
              files: [],
            },
          ]
        );
        const createStub = sandbox.stub(github, 'createPullRequest').resolves({
          number: 100,
          title: 'chore: release main',
          body: 'body',
          headBranchName: 'release-please--branches--main--suffix--a',
          baseBranchName: 'main',
          labels: labelsA,
          files: [],
        });
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'simple',
              component: 'pkg1',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
          },
          {
            branchSuffix: 'a',
            labels: labelsA,
          }
        );
        sandbox.stub(manifest, 'buildPullRequests').resolves([
          {
            title: PullRequestTitle.ofTargetBranch('main'),
            body: new PullRequestBody([{notes: 'Some release notes'}]),
            updates: [],
            labels: labelsA,
            headRefName: 'release-please--branches--main--suffix--a',
            draft: false,
          },
        ]);
        const pullRequests = await manifest.createPullRequests();
        if (expectCreated) {
          expect(pullRequests).lengthOf(1);
          sinon.assert.calledOnce(createStub);
        } else {
          expect(pullRequests).lengthOf(0);
          sinon.assert.notCalled(createStub);
        }
      });
    }

    describe('with an overflowing body', () => {
      const body = new PullRequestBody(mockReleaseData(1000), {
        useComponents: true,
      });

      it('updates an existing pull request', async function () {
        sandbox
          .stub(github, 'getFileContentsOnBranch')
          .withArgs('README.md', 'main')
          .resolves(buildGitHubFileRaw('some-content'));
        stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
        mockPullRequests(
          github,
          [
            {
              number: 22,
              title: 'pr title1',
              body: pullRequestBody('release-notes/single.txt'),
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              labels: ['autorelease: pending'],
              files: [],
            },
          ],
          []
        );
        sandbox
          .stub(github, 'updatePullRequest')
          .withArgs(
            22,
            sinon.match.any,
            sinon.match.any,
            sinon.match.has('pullRequestOverflowHandler', sinon.match.truthy)
          )
          .resolves({
            number: 22,
            title: 'pr title1',
            body: 'pr body1',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: [],
            files: [],
          });
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
            },
            'path/b': {
              releaseType: 'node',
              component: 'pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          },
          {
            separatePullRequests: true,
            plugins: ['node-workspace'],
          }
        );
        sandbox.stub(manifest, 'buildPullRequests').resolves([
          {
            title: PullRequestTitle.ofTargetBranch('main'),
            body,
            updates: [
              {
                path: 'README.md',
                createIfMissing: false,
                updater: new RawContent('some raw content'),
              },
            ],
            labels: [],
            headRefName: 'release-please/branches/main',
            draft: false,
          },
        ]);
        const pullRequestNumbers = await manifest.createPullRequests();
        expect(pullRequestNumbers).lengthOf(1);
      });

      it('ignores an existing pull request if there are no changes', async function () {
        sandbox
          .stub(github, 'getFileContentsOnBranch')
          .withArgs('README.md', 'main')
          .resolves(buildGitHubFileRaw('some-content'))
          .withArgs('release-notes.md', 'my-head-branch--release-notes')
          .resolves(buildGitHubFileRaw(body.toString()));
        stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
        mockPullRequests(
          github,
          [
            {
              number: 22,
              title: 'pr title1',
              body: pullRequestBody('release-notes/overflow.txt'),
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              labels: ['autorelease: pending'],
              files: [],
            },
          ],
          []
        );
        sandbox
          .stub(github, 'updatePullRequest')
          .withArgs(
            22,
            sinon.match.any,
            sinon.match.any,
            sinon.match.has('pullRequestOverflowHandler', sinon.match.truthy)
          )
          .resolves({
            number: 22,
            title: 'pr title1',
            body: 'pr body1',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: [],
            files: [],
          });
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
            },
            'path/b': {
              releaseType: 'node',
              component: 'pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          },
          {
            separatePullRequests: true,
            plugins: ['node-workspace'],
          }
        );
        sandbox.stub(manifest, 'buildPullRequests').resolves([
          {
            title: PullRequestTitle.ofTargetBranch('main'),
            body,
            updates: [
              {
                path: 'README.md',
                createIfMissing: false,
                updater: new RawContent('some raw content'),
              },
            ],
            labels: [],
            headRefName: 'release-please/branches/main',
            draft: false,
          },
        ]);
        const pullRequestNumbers = await manifest.createPullRequests();
        expect(pullRequestNumbers).lengthOf(0);
      });

      it('updates an existing pull request without changes if set to always update', async function () {
        sandbox
          .stub(github, 'getFileContentsOnBranch')
          .withArgs('README.md', 'main')
          .resolves(buildGitHubFileRaw('some-content'))
          .withArgs('release-notes.md', 'my-head-branch--release-notes')
          .resolves(buildGitHubFileRaw(body.toString()));
        stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
        mockPullRequests(
          github,
          [
            {
              number: 22,
              title: 'pr title1',
              body: pullRequestBody('release-notes/overflow.txt'),
              headBranchName: 'release-please/branches/main',
              baseBranchName: 'main',
              labels: ['autorelease: pending'],
              files: [],
            },
          ],
          []
        );
        sandbox
          .stub(github, 'updatePullRequest')
          .withArgs(
            22,
            sinon.match.any,
            sinon.match.any,
            sinon.match.has('pullRequestOverflowHandler', sinon.match.truthy)
          )
          .resolves({
            number: 22,
            title: 'pr title1',
            body: 'pr body1',
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: [],
            files: [],
          });
        const manifest = new Manifest(
          github,
          'main',
          {
            'path/a': {
              releaseType: 'node',
              component: 'pkg1',
            },
            'path/b': {
              releaseType: 'node',
              component: 'pkg2',
            },
          },
          {
            'path/a': Version.parse('1.0.0'),
            'path/b': Version.parse('0.2.3'),
          },
          {
            separatePullRequests: true,
            alwaysUpdate: true,
            plugins: ['node-workspace'],
          }
        );
        sandbox.stub(manifest, 'buildPullRequests').resolves([
          {
            title: PullRequestTitle.ofTargetBranch('main'),
            body,
            updates: [
              {
                path: 'README.md',
                createIfMissing: false,
                updater: new RawContent('some raw content'),
              },
            ],
            labels: [],
            headRefName: 'release-please/branches/main',
            draft: false,
          },
        ]);
        const pullRequestNumbers = await manifest.createPullRequests();
        expect(pullRequestNumbers).lengthOf(1);
      });
    });

    it('updates an existing snapshot pull request', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(
        github,
        [
          {
            number: 22,
            title: 'pr title1',
            body: new PullRequestBody([]).toString(),
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: ['autorelease: snapshot'],
            files: [],
          },
        ],
        []
      );
      sandbox
        .stub(github, 'updatePullRequest')
        .withArgs(22, sinon.match.any, sinon.match.any, sinon.match.any)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: ['autorelease: snapshot'],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'java',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'java',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'SNAPSHOT bump',
            },
          ]),
          updates: [
            {
              path: 'pom.xml',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(1);
    });

    it('skips pull requests if there are pending, merged pull requests', async () => {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      mockPullRequests(
        github,
        [],
        [
          {
            number: 22,
            title: 'pr title1',
            body: new PullRequestBody([]).toString(),
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: ['autorelease: pending'],
            files: [],
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(0);
    });

    it('reopens snoozed, closed pull request if there are changes', async function () {
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      stubSuggesterWithSnapshot(sandbox, this.test!.fullTitle());
      mockPullRequests(
        github,
        [],
        [],
        [
          {
            number: 22,
            title: 'pr title1',
            body: new PullRequestBody([]).toString(),
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: ['autorelease: pending', 'autorelease: snooze'],
            files: [],
          },
        ]
      );
      sandbox
        .stub(github, 'updatePullRequest')
        .withArgs(22, sinon.match.any, sinon.match.any, sinon.match.any)
        .resolves({
          number: 22,
          title: 'pr title1',
          body: 'pr body1',
          headBranchName: 'release-please/branches/main',
          baseBranchName: 'main',
          labels: [],
          files: [],
        });
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body: new PullRequestBody([
            {
              notes: 'Some release notes',
            },
          ]),
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(1);
      sinon.assert.calledOnce(removeLabelsStub);
    });

    it('ignores snoozed, closed pull request if there are no changes', async () => {
      const body = new PullRequestBody([
        {
          notes: '## 1.1.0\n\nSome release notes',
        },
      ]);
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs('README.md', 'main')
        .resolves(buildGitHubFileRaw('some-content'));
      mockPullRequests(
        github,
        [],
        [],
        [
          {
            number: 22,
            title: 'pr title1',
            body: body.toString(),
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            labels: ['autorelease: closed', 'autorelease: snooze'],
            files: [],
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          'path/a': {
            releaseType: 'node',
            component: 'pkg1',
          },
          'path/b': {
            releaseType: 'node',
            component: 'pkg2',
          },
        },
        {
          'path/a': Version.parse('1.0.0'),
          'path/b': Version.parse('0.2.3'),
        },
        {
          separatePullRequests: true,
          plugins: ['node-workspace'],
        }
      );
      sandbox.stub(manifest, 'buildPullRequests').resolves([
        {
          title: PullRequestTitle.ofTargetBranch('main'),
          body,
          updates: [
            {
              path: 'README.md',
              createIfMissing: false,
              updater: new RawContent('some raw content'),
            },
          ],
          labels: [],
          headRefName: 'release-please/branches/main',
          draft: false,
        },
      ]);
      const pullRequestNumbers = await manifest.createPullRequests();
      expect(pullRequestNumbers).lengthOf(0);
    });
  });

  describe('buildReleases', () => {
    it('should handle a single manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('release-brancher-v1.3.1');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Bug Fixes'));
      expect(releases[0].path).to.eql('.');
      expect(releases[0].name).to.eql('release-brancher: v1.3.1');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.undefined;
    });

    it('should handle a multiple manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/multiple.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(4);
      expect(releases[0].tag.toString()).to.eql('bot-config-utils-v3.2.0');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[0].path).to.eql('packages/bot-config-utils');
      expect(releases[0].name).to.eql('bot-config-utils: v3.2.0');
      expect(releases[1].tag.toString()).to.eql('label-utils-v1.1.0');
      expect(releases[1].sha).to.eql('abc123');
      expect(releases[1].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[1].path).to.eql('packages/label-utils');
      expect(releases[1].name).to.eql('label-utils: v1.1.0');
      expect(releases[2].tag.toString()).to.eql('object-selector-v1.1.0');
      expect(releases[2].sha).to.eql('abc123');
      expect(releases[2].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[2].path).to.eql('packages/object-selector');
      expect(releases[2].name).to.eql('object-selector: v1.1.0');
      expect(releases[3].tag.toString()).to.eql('datastore-lock-v2.1.0');
      expect(releases[3].sha).to.eql('abc123');
      expect(releases[3].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[3].path).to.eql('packages/datastore-lock');
      expect(releases[3].name).to.eql('datastore-lock: v2.1.0');
    });

    it('should handle a mixed manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody(
              'release-notes/mixed-componentless-manifest.txt'
            ),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
            includeComponentInTag: false,
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(2);
      expect(releases[0].tag.toString()).to.eql('v3.2.0');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[0].path).to.eql('packages/bot-config-utils');
      expect(releases[0].name).to.eql('v3.2.0');
      expect(releases[1].tag.toString()).to.eql('label-utils-v1.1.0');
      expect(releases[1].sha).to.eql('abc123');
      expect(releases[1].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[1].path).to.eql('packages/label-utils');
      expect(releases[1].name).to.eql('label-utils: v1.1.0');
    });

    it('should handle a single standalone release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please--branches--main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
          },
        },
        {
          '.': Version.parse('3.2.6'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v3.2.7');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### [3.2.7]'));
      expect(releases[0].path).to.eql('.');
      expect(releases[0].name).to.eql('v3.2.7');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.undefined;
    });

    for (const {title, headBranchName, manifestOptions} of [
      {
        title:
          'builds releases from a merged pull request on the suffixed branch',
        headBranchName: 'release-please--branches--main--suffix--core',
        manifestOptions: {branchSuffix: 'core'},
      },
      {
        title:
          'still processes a suffixed merged pull request without branch-suffix',
        headBranchName: 'release-please--branches--main--suffix--other',
        manifestOptions: {},
      },
    ]) {
      it(title, async () => {
        const manifest = setUpMultipleNodeRelease(
          github,
          headBranchName,
          manifestOptions
        );
        const releases = await manifest.buildReleases();
        expect(releases.map(release => release.tag.toString())).to.eql(
          MULTIPLE_RELEASE_TAGS
        );
      });
    }

    it('builds a release for a root-only manifest from a suffixed branch', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please--branches--main--suffix--core',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
          },
        },
        {
          '.': Version.parse('3.2.6'),
        },
        {
          branchSuffix: 'core',
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v3.2.7');
      expect(releases[0].path).to.eql('.');
    });

    it('should handle a single component release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please--branches--main--components--foo',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            component: 'foo',
            includeComponentInTag: false,
          },
        },
        {
          '.': Version.parse('3.2.6'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v3.2.7');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### [3.2.7]'));
      expect(releases[0].path).to.eql('.');
      expect(releases[0].name).to.eql('v3.2.7');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.undefined;
    });

    it('should allow skipping releases', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/multiple.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
            skipGithubRelease: true,
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(3);
      expect(releases[0].tag.toString()).to.eql('bot-config-utils-v3.2.0');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[1].tag.toString()).to.eql('label-utils-v1.1.0');
      expect(releases[1].sha).to.eql('abc123');
      expect(releases[1].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[2].tag.toString()).to.eql('datastore-lock-v2.1.0');
      expect(releases[2].sha).to.eql('abc123');
      expect(releases[2].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
    });

    it('should build draft releases', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            draft: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v1.3.1');
      expect(releases[0].draft).to.be.true;
      expect(releases[0].prerelease).to.be.undefined;
    });

    it('should build draft releases with forced tag', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            draft: true,
            forceTag: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v1.3.1');
      expect(releases[0].draft).to.be.true;
      expect(releases[0].forceTag).to.be.true;
      expect(releases[0].prerelease).to.be.undefined;
    });

    it('should build draft releases manifest wide', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.3.1'),
        },
        {
          draft: true,
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v1.3.1');
      expect(releases[0].draft).to.be.true;
      expect(releases[0].prerelease).to.be.undefined;
    });

    it('should build prerelease releases from beta', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody(
              'release-notes/single-manifest-prerelease.txt'
            ),
            labels: ['autorelease: pending'],
            files: [''],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            prerelease: true,
          },
        },
        {
          '.': Version.parse('1.3.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v1.3.1-beta1');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.true;
      expect(releases[0].tag.toString()).to.eql(
        'release-brancher-v1.3.1-beta1'
      );
    });

    it('should build prerelease releases from pre-major', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody(
              'release-notes/single-manifest-pre-major.txt'
            ),
            labels: ['autorelease: pending'],
            files: [''],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            prerelease: true,
          },
        },
        {
          '.': Version.parse('0.1.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v0.2.0');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.true;
      expect(releases[0].tag.toString()).to.eql('release-brancher-v0.2.0');
    });

    it('should not build prerelease releases from non-prerelease', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [''],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            prerelease: true,
          },
        },
        {
          '.': Version.parse('1.3.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].name).to.eql('release-brancher: v1.3.1');
      expect(releases[0].draft).to.be.undefined;
      expect(releases[0].prerelease).to.be.false;
      expect(releases[0].tag.toString()).to.eql('release-brancher-v1.3.1');
    });

    it('should skip component in tag', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName:
              'release-please--branches--main--components--release-brancher',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release v1.3.1',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            includeComponentInTag: false,
          },
        },
        {
          '.': Version.parse('1.3.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v1.3.1');
    });

    it('should handle customized pull request title', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'release: 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            pullRequestTitlePattern: 'release: ${version}',
          },
        },
        {
          '.': Version.parse('3.2.6'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v3.2.7');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### [3.2.7]'));
      expect(releases[0].path).to.eql('.');
    });

    it('should handle customized group pull request title', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release v3.3.0',
            body: pullRequestBody('release-notes/multiple-with-root.txt'),
            labels: ['autorelease: pending'],
            files: [
              'package.json',
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(JSON.stringify({name: '@google-automations/all'}))
        )
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            component: '@google-automations/all',
            includeComponentInTag: false,
          },
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('3.2.0'),
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        },
        {
          groupPullRequestTitlePattern: 'chore: release v${version}',
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(5);
      // 3.3.0
      expect(releases[0].tag.toString()).to.eql('v3.3.0');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[0].path).to.eql('.');
      expect(releases[0].name).to.eql('v3.3.0');
      // @google-automations/bot-config-utils: 3.2.0
      expect(releases[1].tag.toString()).to.eql('bot-config-utils-v3.2.0');
      expect(releases[1].sha).to.eql('abc123');
      expect(releases[1].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[1].path).to.eql('packages/bot-config-utils');
      expect(releases[1].name).to.eql('bot-config-utils: v3.2.0');
      // @google-automations/label-utils: 1.1.0
      expect(releases[2].tag.toString()).to.eql('label-utils-v1.1.0');
      expect(releases[2].sha).to.eql('abc123');
      expect(releases[2].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[2].path).to.eql('packages/label-utils');
      expect(releases[2].name).to.eql('label-utils: v1.1.0');
      // @google-automations/object-selector: 1.1.0
      expect(releases[3].tag.toString()).to.eql('object-selector-v1.1.0');
      expect(releases[3].sha).to.eql('abc123');
      expect(releases[3].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[3].path).to.eql('packages/object-selector');
      expect(releases[3].name).to.eql('object-selector: v1.1.0');
      // @google-automations/datastore-lock: 2.1.0
      expect(releases[4].tag.toString()).to.eql('datastore-lock-v2.1.0');
      expect(releases[4].sha).to.eql('abc123');
      expect(releases[4].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[4].path).to.eql('packages/datastore-lock');
      expect(releases[4].name).to.eql('datastore-lock: v2.1.0');
    });

    it('should skip component releases for non-component configs', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName:
              'release-please--branches--main--components--storage',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release storage 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            includeComponentInTag: false,
          },
        },
        {
          '.': Version.parse('3.2.6'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(0);
    });

    it('should handle complex title and base branch', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName:
              'release-please--branches--hotfix/v3.1.0-bug--components--my-package-name',
            baseBranchName: 'hotfix/v3.1.0-bug',
            number: 1234,
            title: '[HOTFIX] - chore(hotfix/v3.1.0-bug): release 3.1.0-hotfix1',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'hotfix/v3.1.0-bug',
        {
          '.': {
            releaseType: 'simple',
            pullRequestTitlePattern:
              '[HOTFIX] - chore${scope}: release${component} ${version}',
            packageName: 'my-package-name',
            includeComponentInTag: false,
            prerelease: undefined,
          },
        },
        {
          '.': Version.parse('3.1.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(1);
      expect(releases[0].tag.toString()).to.eql('v3.1.0-hotfix1');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes).to.be.a('string');
      expect(releases[0].path).to.eql('.');
    });

    it('should find the correct number of releases with a componentless tag', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please--branches--main',
            baseBranchName: 'main',
            number: 2,
            title: 'chore: release v1.0.1',
            body: pullRequestBody('release-notes/grouped.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
            pullRequestTitlePattern: 'chore: release v${version}',
            component: 'base',
            includeComponentInTag: false,
          },
          api: {
            releaseType: 'simple',
            component: 'api',
          },
          chat: {
            releaseType: 'simple',
            component: 'chat',
          },
          cmds: {
            releaseType: 'simple',
            component: 'cmds',
          },
          presence: {
            releaseType: 'simple',
            component: 'presence',
          },
        },
        {
          '.': Version.parse('1.0.0'),
          api: Version.parse('1.0.0'),
          chat: Version.parse('1.0.0'),
          cmds: Version.parse('1.0.0'),
          presence: Version.parse('1.0.0'),
        },
        {
          groupPullRequestTitlePattern: 'chore: release v${version}',
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(2);
    });

    it('should handle overflowing release notes', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/overflow.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        )
        // This branch is parsed from the overflow PR body
        .withArgs('release-notes.md', 'my-head-branch--release-notes')
        .resolves(
          buildGitHubFileRaw(pullRequestBody('release-notes/multiple.txt'))
        );
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      const releases = await manifest.buildReleases();
      expect(releases).lengthOf(4);
      expect(releases[0].tag.toString()).to.eql('bot-config-utils-v3.2.0');
      expect(releases[0].sha).to.eql('abc123');
      expect(releases[0].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[0].path).to.eql('packages/bot-config-utils');
      expect(releases[0].name).to.eql('bot-config-utils: v3.2.0');
      expect(releases[1].tag.toString()).to.eql('label-utils-v1.1.0');
      expect(releases[1].sha).to.eql('abc123');
      expect(releases[1].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[1].path).to.eql('packages/label-utils');
      expect(releases[1].name).to.eql('label-utils: v1.1.0');
      expect(releases[2].tag.toString()).to.eql('object-selector-v1.1.0');
      expect(releases[2].sha).to.eql('abc123');
      expect(releases[2].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[2].path).to.eql('packages/object-selector');
      expect(releases[2].name).to.eql('object-selector: v1.1.0');
      expect(releases[3].tag.toString()).to.eql('datastore-lock-v2.1.0');
      expect(releases[3].sha).to.eql('abc123');
      expect(releases[3].notes)
        .to.be.a('string')
        .and.satisfy((msg: string) => msg.startsWith('### Features'));
      expect(releases[3].path).to.eql('packages/datastore-lock');
      expect(releases[3].name).to.eql('datastore-lock: v2.1.0');
    });
  });

  describe('createReleases', () => {
    it('should handle a single manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      mockCreateRelease(github, [
        {id: 123456, sha: 'abc123', tagName: 'release-brancher-v1.3.1'},
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      expect(releases[0]!.path).to.eql('.');
      expect(releases[0]!.prNumber).to.eql(1234);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    for (const {title, headBranchName} of [
      {
        title: 'tags a merged pull request on the suffixed branch',
        headBranchName: 'release-please--branches--main--suffix--core',
      },
      {
        title:
          'still tags a merged pull request on the default branch after switching to branch-suffix',
        headBranchName: 'release-please--branches--main',
      },
    ]) {
      it(title, async () => {
        const manifest = setUpMultipleNodeRelease(github, headBranchName, {
          branchSuffix: 'core',
        });
        mockCreateRelease(
          github,
          MULTIPLE_RELEASE_TAGS.map((tagName, index) => ({
            id: index + 1,
            sha: 'abc123',
            tagName,
          }))
        );
        sandbox.stub(github, 'commentOnIssue').resolves();
        const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
        sandbox.stub(github, 'removeIssueLabels').resolves();
        const releases = await manifest.createReleases();
        expect(releases.map(release => release!.tagName)).to.eql(
          MULTIPLE_RELEASE_TAGS
        );
        sinon.assert.calledOnceWithExactly(
          addLabelsStub,
          ['autorelease: tagged'],
          1234
        );
      });
    }

    it('two manifests each tag only their own merged pull request', async () => {
      const mergedPullRequests: PullRequest[] = [
        {
          headBranchName: 'release-please--branches--main--suffix--a',
          baseBranchName: 'main',
          number: 1,
          title: 'chore: release main',
          body: new PullRequestBody(
            [
              {
                component: 'pkg-a',
                version: Version.parse('1.1.0'),
                notes: '### Features\n\n* a feature',
              },
            ],
            {useComponents: true}
          ).toString(),
          labels: ['autorelease: pending', 'release-group: a'],
          files: [],
          sha: 'aaa111',
        },
        {
          headBranchName: 'release-please--branches--main--suffix--b',
          baseBranchName: 'main',
          number: 2,
          title: 'chore: release main',
          body: new PullRequestBody(
            [
              {
                component: 'pkg-b',
                version: Version.parse('2.1.0'),
                notes: '### Features\n\n* b feature',
              },
            ],
            {useComponents: true}
          ).toString(),
          labels: ['autorelease: pending', 'release-group: b'],
          files: [],
          sha: 'bbb222',
        },
      ];
      sandbox
        .stub(github, 'pullRequestIterator')
        .callsFake((_targetBranch: string, status?: string) =>
          (async function* () {
            if (status === 'MERGED') {
              yield* mergedPullRequests;
            }
          })()
        );
      const createReleaseStub = mockCreateRelease(github, [
        {id: 1, sha: 'aaa111', tagName: 'pkg-a-v1.1.0'},
        {id: 2, sha: 'bbb222', tagName: 'pkg-b-v2.1.0'},
      ]);
      sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const buildGroupManifest = (group: 'a' | 'b', version: string) =>
        new Manifest(
          github,
          'main',
          {
            [`packages/${group}`]: {
              releaseType: 'simple',
              component: `pkg-${group}`,
            },
          },
          {
            [`packages/${group}`]: Version.parse(version),
          },
          {
            branchSuffix: group,
            labels: ['autorelease: pending', `release-group: ${group}`],
          }
        );

      const releasesA = await buildGroupManifest('a', '1.0.0').createReleases();
      expect(releasesA.map(release => release!.tagName)).to.eql([
        'pkg-a-v1.1.0',
      ]);
      expect(releasesA[0]!.prNumber).to.eql(1);
      sinon.assert.calledOnce(createReleaseStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1
      );
      sinon.assert.neverCalledWith(removeLabelsStub, sinon.match.any, 2);

      createReleaseStub.resetHistory();
      addLabelsStub.resetHistory();
      removeLabelsStub.resetHistory();

      const releasesB = await buildGroupManifest('b', '2.0.0').createReleases();
      expect(releasesB.map(release => release!.tagName)).to.eql([
        'pkg-b-v2.1.0',
      ]);
      expect(releasesB[0]!.prNumber).to.eql(2);
      sinon.assert.calledOnce(createReleaseStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        2
      );
      sinon.assert.neverCalledWith(removeLabelsStub, sinon.match.any, 1);
    });

    it('should handle a multiple manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/multiple.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );

      mockCreateRelease(github, [
        {id: 1, sha: 'abc123', tagName: 'bot-config-utils-v3.2.0'},
        {id: 2, sha: 'abc123', tagName: 'label-utils-v1.1.0'},
        {id: 3, sha: 'abc123', tagName: 'object-selector-v1.1.0'},
        {id: 4, sha: 'abc123', tagName: 'datastore-lock-v2.1.0'},
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(4);
      expect(releases[0]!.tagName).to.eql('bot-config-utils-v3.2.0');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.be.string;
      expect(releases[0]!.path).to.eql('packages/bot-config-utils');
      expect(releases[0]!.prNumber).to.eql(1234);
      expect(releases[1]!.tagName).to.eql('label-utils-v1.1.0');
      expect(releases[1]!.sha).to.eql('abc123');
      expect(releases[1]!.notes).to.be.string;
      expect(releases[1]!.path).to.eql('packages/label-utils');
      expect(releases[1]!.prNumber).to.eql(1234);
      expect(releases[2]!.tagName).to.eql('object-selector-v1.1.0');
      expect(releases[2]!.sha).to.eql('abc123');
      expect(releases[2]!.notes).to.be.string;
      expect(releases[2]!.path).to.eql('packages/object-selector');
      expect(releases[2]!.prNumber).to.eql(1234);
      expect(releases[3]!.tagName).to.eql('datastore-lock-v2.1.0');
      expect(releases[3]!.sha).to.eql('abc123');
      expect(releases[3]!.notes).to.be.string;
      expect(releases[3]!.path).to.eql('packages/datastore-lock');
      expect(releases[3]!.prNumber).to.eql(1234);
      sinon.assert.callCount(commentStub, 1);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should handle a single standalone release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore(main): release 3.2.7',
            body: pullRequestBody('release-notes/single.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'simple',
          },
        },
        {
          '.': Version.parse('3.2.6'),
        }
      );
      mockCreateRelease(github, [
        {id: 123456, sha: 'abc123', tagName: 'v3.2.7'},
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('v3.2.7');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.be.string;
      expect(releases[0]!.path).to.eql('.');
      expect(releases[0]!.prNumber).to.eql(1234);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should allow customizing pull request labels', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['some-pull-request-label'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      mockCreateRelease(github, [
        {id: 123456, sha: 'abc123', tagName: 'release-brancher-v1.3.1'},
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
          },
        },
        {
          '.': Version.parse('1.3.1'),
        },
        {
          labels: ['some-pull-request-label'],
          releaseLabels: ['some-tagged-label'],
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['some-tagged-label'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['some-pull-request-label'],
        1234
      );
    });

    it('should create a draft release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const githubReleaseStub = mockCreateRelease(github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'release-brancher-v1.3.1',
          draft: true,
        },
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            draft: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      expect(releases[0]!.draft).to.be.true;
      sinon.assert.calledOnceWithExactly(githubReleaseStub, sinon.match.any, {
        draft: true,
        prerelease: undefined,
        forceTag: undefined,
        makeLatest: undefined,
      } as ReleaseOptions);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should create a draft release with forced tag', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const githubReleaseStub = mockCreateRelease(github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'release-brancher-v1.3.1',
          draft: true,
        },
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            draft: true,
            forceTag: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      expect(releases[0]!.draft).to.be.true;
      sinon.assert.calledOnceWithExactly(githubReleaseStub, sinon.match.any, {
        draft: true,
        prerelease: undefined,
        forceTag: true,
        makeLatest: undefined,
      } as ReleaseOptions);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should create a release that is not marked latest', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const githubReleaseStub = mockCreateRelease(github, [
        {id: 123456, sha: 'abc123', tagName: 'release-brancher-v1.3.1'},
      ]);
      sandbox.stub(github, 'commentOnIssue').resolves();
      sandbox.stub(github, 'addIssueLabels').resolves();
      sandbox.stub(github, 'removeIssueLabels').resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            makeLatest: false,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      sinon.assert.calledOnceWithExactly(githubReleaseStub, sinon.match.any, {
        draft: undefined,
        prerelease: undefined,
        forceTag: undefined,
        makeLatest: false,
      } as ReleaseOptions);
    });

    it('should create a prerelease release from beta', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody(
              'release-notes/single-manifest-prerelease.txt'
            ),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const githubReleaseStub = mockCreateRelease(github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'release-brancher-v1.3.1-beta1',
          prerelease: true,
        },
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            prerelease: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1-beta1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      expect(releases[0]!.draft).to.be.undefined;
      sinon.assert.calledOnceWithExactly(githubReleaseStub, sinon.match.any, {
        draft: undefined,
        prerelease: true,
        forceTag: undefined,
        makeLatest: undefined,
      } as ReleaseOptions);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should not create a prerelease release from non-prerelease', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/single-manifest.txt'),
            labels: ['autorelease: pending'],
            files: [],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-cloud/release-brancher'})
          )
        );
      const githubReleaseStub = mockCreateRelease(github, [
        {
          id: 123456,
          sha: 'abc123',
          tagName: 'release-brancher-v1.3.1',
          prerelease: false,
        },
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          '.': {
            releaseType: 'node',
            prerelease: true,
          },
        },
        {
          '.': Version.parse('1.3.1'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(1);
      expect(releases[0]!.tagName).to.eql('release-brancher-v1.3.1');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.eql('some release notes');
      expect(releases[0]!.draft).to.be.undefined;
      sinon.assert.calledOnceWithExactly(githubReleaseStub, sinon.match.any, {
        draft: undefined,
        prerelease: false,
        forceTag: undefined,
        makeLatest: undefined,
      } as ReleaseOptions);
      sinon.assert.calledOnce(commentStub);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should handle partially failed manifest release', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/multiple.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );

      mockCreateRelease(github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'bot-config-utils-v3.2.0',
          duplicate: true,
        },
        {id: 2, sha: 'abc123', tagName: 'label-utils-v1.1.0'},
        {id: 3, sha: 'abc123', tagName: 'object-selector-v1.1.0'},
        {id: 4, sha: 'abc123', tagName: 'datastore-lock-v2.1.0'},
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      const releases = await manifest.createReleases();
      expect(releases).lengthOf(3);
      expect(releases[0]!.tagName).to.eql('label-utils-v1.1.0');
      expect(releases[0]!.sha).to.eql('abc123');
      expect(releases[0]!.notes).to.be.string;
      expect(releases[0]!.path).to.eql('packages/label-utils');
      expect(releases[1]!.tagName).to.eql('object-selector-v1.1.0');
      expect(releases[1]!.sha).to.eql('abc123');
      expect(releases[1]!.notes).to.be.string;
      expect(releases[1]!.path).to.eql('packages/object-selector');
      expect(releases[2]!.tagName).to.eql('datastore-lock-v2.1.0');
      expect(releases[2]!.sha).to.eql('abc123');
      expect(releases[2]!.notes).to.be.string;
      expect(releases[2]!.path).to.eql('packages/datastore-lock');
      sinon.assert.callCount(commentStub, 1);
      sinon.assert.calledOnceWithExactly(
        addLabelsStub,
        ['autorelease: tagged'],
        1234
      );
      sinon.assert.calledOnceWithExactly(
        removeLabelsStub,
        ['autorelease: pending'],
        1234
      );
    });

    it('should throw DuplicateReleaseError if all releases already tagged', async () => {
      mockPullRequests(
        github,
        [],
        [
          {
            headBranchName: 'release-please/branches/main',
            baseBranchName: 'main',
            number: 1234,
            title: 'chore: release main',
            body: pullRequestBody('release-notes/multiple.txt'),
            labels: ['autorelease: pending'],
            files: [
              'packages/bot-config-utils/package.json',
              'packages/label-utils/package.json',
              'packages/object-selector/package.json',
              'packages/datastore-lock/package.json',
            ],
            sha: 'abc123',
          },
        ]
      );
      const getFileContentsStub = sandbox.stub(
        github,
        'getFileContentsOnBranch'
      );
      getFileContentsStub
        .withArgs('packages/bot-config-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/bot-config-utils'})
          )
        )
        .withArgs('packages/label-utils/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/label-utils'})
          )
        )
        .withArgs('packages/object-selector/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/object-selector'})
          )
        )
        .withArgs('packages/datastore-lock/package.json', 'main')
        .resolves(
          buildGitHubFileRaw(
            JSON.stringify({name: '@google-automations/datastore-lock'})
          )
        );

      mockCreateRelease(github, [
        {
          id: 1,
          sha: 'abc123',
          tagName: 'bot-config-utils-v3.2.0',
          duplicate: true,
        },
        {id: 2, sha: 'abc123', tagName: 'label-utils-v1.1.0', duplicate: true},
        {
          id: 3,
          sha: 'abc123',
          tagName: 'object-selector-v1.1.0',
          duplicate: true,
        },
        {
          id: 4,
          sha: 'abc123',
          tagName: 'datastore-lock-v2.1.0',
          duplicate: true,
        },
      ]);
      const commentStub = sandbox.stub(github, 'commentOnIssue').resolves();
      const addLabelsStub = sandbox.stub(github, 'addIssueLabels').resolves();
      const removeLabelsStub = sandbox
        .stub(github, 'removeIssueLabels')
        .resolves();
      const manifest = new Manifest(
        github,
        'main',
        {
          'packages/bot-config-utils': {
            releaseType: 'node',
          },
          'packages/label-utils': {
            releaseType: 'node',
          },
          'packages/object-selector': {
            releaseType: 'node',
          },
          'packages/datastore-lock': {
            releaseType: 'node',
          },
        },
        {
          'packages/bot-config-utils': Version.parse('3.1.4'),
          'packages/label-utils': Version.parse('1.0.1'),
          'packages/object-selector': Version.parse('1.0.2'),
          'packages/datastore-lock': Version.parse('2.0.0'),
        }
      );
      try {
        await manifest.createReleases();
        expect(false).to.be.true;
      } catch (err) {
        expect(err).instanceof(DuplicateReleaseError);
      }
      sinon.assert.notCalled(commentStub);
      sinon.assert.calledOnce(addLabelsStub);
      sinon.assert.calledOnce(removeLabelsStub);
    });
  });
});
