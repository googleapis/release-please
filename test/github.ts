// Copyright 2019 Google LLC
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

import * as nock from 'nock';
import {expect} from 'chai';
import {afterEach, beforeEach, describe, it} from 'mocha';
nock.disableNetConnect();

import {readFileSync} from 'fs';
import {resolve} from 'path';
import * as snapshot from 'snap-shot-it';
import * as sinon from 'sinon';
import * as codeSuggester from '../src/util/code-suggester';

import {GitHub, GitHubRelease} from '../src/github';
import {
  GitHubApi,
  GH_API_URL,
  isTransientGraphqlError,
} from '../src/github-api';
import {PullRequest} from '../src/pull-request';
import {TagName} from '../src/util/tag-name';
import {Version} from '../src/version';
import assert = require('assert');
import {
  DuplicateReleaseError,
  GitHubAPIError,
  FileNotFoundError,
} from '../src/errors';
import {fail} from 'assert';
import {PullRequestBody} from '../src/util/pull-request-body';
import {PullRequestTitle} from '../src/util/pull-request-title';
import {ReleasePleaseManifest} from '../src/updaters/release-please-manifest';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {HttpProxyAgent} from 'http-proxy-agent';
import {Commit} from '../src/commit';
import {mockReleaseData, MockPullRequestOverflowHandler} from './helpers';
const fetch = require('node-fetch');

const fixturesPath = './test/fixtures';
const sandbox = sinon.createSandbox();

describe('GitHub', () => {
  let github: GitHub;
  let req: nock.Scope;

  function getNock() {
    return nock('https://api.github.com/')
      .get('/repos/fake/fake')
      .optionally()
      .reply(200, {
        default_branch: 'main',
      });
  }

  beforeEach(async () => {
    // Reset this before each test so we get a consistent
    // set of requests (some things are cached).
    github = await GitHub.create({
      owner: 'fake',
      repo: 'fake',
      defaultBranch: 'main',
      fetch,
    });

    // This shared nock will take care of some common requests.
    req = getNock();
  });
  afterEach(() => {
    sandbox.restore();
  });

  describe('create', () => {
    it('allows configuring the default branch explicitly', async () => {
      const github = await GitHub.create({
        owner: 'some-owner',
        repo: 'some-repo',
        defaultBranch: 'some-branch',
        fetch,
      });
      expect(github.repository.defaultBranch).to.eql('some-branch');
    });

    it('fetches the default branch', async () => {
      req.get('/repos/some-owner/some-repo').reply(200, {
        default_branch: 'some-branch-from-api',
      });
      const github = await GitHub.create({
        owner: 'some-owner',
        repo: 'some-repo',
        fetch,
      });

      expect(github.repository.defaultBranch).to.eql('some-branch-from-api');
    });

    it('default agent is undefined when no proxy option passed ', () => {
      expect(GitHubApi.createDefaultAgent('test_url')).eq(undefined);
    });

    it('should return a https agent', () => {
      expect(
        GitHubApi.createDefaultAgent(GH_API_URL, {
          host: 'http://proxy.com',
          port: 3000,
        })
      ).instanceof(HttpsProxyAgent);
    });

    it('should throw error when baseUrl is an invalid url', () => {
      expect(() => {
        GitHubApi.createDefaultAgent('invalid_url', {
          host: 'http://proxy.com',
          port: 3000,
        });
      }).to.throw('Invalid URL');
    });

    it('should return a http agent', () => {
      expect(
        GitHubApi.createDefaultAgent('http://www.github.com', {
          host: 'http://proxy.com',
          port: 3000,
        })
      ).instanceof(HttpProxyAgent);
    });
  });

  describe('findFilesByFilename', () => {
    it('returns files matching the requested pattern', async () => {
      const fileSearchResponse = JSON.parse(
        readFileSync(resolve(fixturesPath, 'pom-file-search.json'), 'utf8')
      );
      req
        .get('/repos/fake/fake/git/trees/main?recursive=true')
        .reply(200, fileSearchResponse);
      const pomFiles = await github.findFilesByFilename('pom.xml');
      snapshot(pomFiles);
      req.done();
    });

    const prefixes = [
      'appengine',
      'appengine/',
      '/appengine',
      '/appengine/',
      'appengine\\',
      '\\appengine',
      '\\appengine\\',
    ];
    prefixes.forEach(prefix => {
      it(`scopes pattern matching files to prefix(${prefix})`, async () => {
        const fileSearchResponse = JSON.parse(
          readFileSync(
            resolve(fixturesPath, 'pom-file-search-with-prefix.json'),
            'utf8'
          )
        );
        req
          .get('/repos/fake/fake/git/trees/main?recursive=true')
          .reply(200, fileSearchResponse);
        const pomFiles = await github.findFilesByFilename('pom.xml', prefix);
        req.done();
        expect(pomFiles).to.deep.equal(['pom.xml', 'foo/pom.xml']);
      });
    });
  });

  describe('findFilesByExtension', () => {
    it('returns files matching the requested pattern', async () => {
      const fileSearchResponse = JSON.parse(
        readFileSync(resolve(fixturesPath, 'pom-file-search.json'), 'utf8')
      );
      req
        .get('/repos/fake/fake/git/trees/main?recursive=true')
        .reply(200, fileSearchResponse);
      const pomFiles = await github.findFilesByExtension('xml');
      snapshot(pomFiles);
      req.done();
    });

    const prefixes = [
      'appengine',
      'appengine/',
      '/appengine',
      '/appengine/',
      'appengine\\',
      '\\appengine',
      '\\appengine\\',
    ];
    prefixes.forEach(prefix => {
      it(`scopes pattern matching files to prefix(${prefix})`, async () => {
        const fileSearchResponse = JSON.parse(
          readFileSync(
            resolve(fixturesPath, 'pom-file-search-with-prefix.json'),
            'utf8'
          )
        );
        req
          .get('/repos/fake/fake/git/trees/main?recursive=true')
          .reply(200, fileSearchResponse);
        const pomFiles = await github.findFilesByExtension('xml', prefix);
        req.done();
        expect(pomFiles).to.deep.equal(['pom.xml', 'foo/pom.xml']);
      });
    });
    it('ensures the prefix is a directory', async () => {
      const fileSearchResponse = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'pom-file-search-with-prefix.json'),
          'utf8'
        )
      );
      req
        .get('/repos/fake/fake/git/trees/main?recursive=true')
        .reply(200, fileSearchResponse);
      const pomFiles = await github.findFilesByExtension('xml', 'appengine');
      req.done();
      expect(pomFiles).to.deep.equal(['pom.xml', 'foo/pom.xml']);
    });
  });

  describe('getFileContents', () => {
    beforeEach(() => {
      const dataAPITreesResponse = JSON.parse(
        readFileSync(
          resolve(
            fixturesPath,
            'github-data-api',
            'data-api-trees-successful-response.json'
          ),
          'utf8'
        )
      );
      req = req
        .get('/repos/fake/fake/git/trees/main?recursive=true')
        .reply(200, dataAPITreesResponse);
    });
    it('should support Github Data API in case of a big file', async () => {
      const dataAPIBlobResponse = JSON.parse(
        readFileSync(
          resolve(
            fixturesPath,
            'github-data-api',
            'data-api-blobs-successful-response.json'
          ),
          'utf8'
        )
      );

      req = req
        .get(
          '/repos/fake/fake/git/blobs/2f3d2c47bf49f81aca0df9ffc49524a213a2dc33'
        )
        .reply(200, dataAPIBlobResponse);

      const fileContents = await github.getFileContents('package-lock.json');
      expect(fileContents).to.have.property('content');
      expect(fileContents).to.have.property('parsedContent');
      expect(fileContents)
        .to.have.property('sha')
        .equal('2f3d2c47bf49f81aca0df9ffc49524a213a2dc33');
      snapshot(fileContents);
      req.done();
    });

    it('should throw a missing file error', async () => {
      await assert.rejects(async () => {
        await github.getFileContents('non-existent-file');
      }, FileNotFoundError);
    });
  });

  describe('pullRequestIterator', () => {
    it('finds merged pull requests with labels', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'merged-pull-requests.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.pullRequestIterator('main');
      const pullRequests: PullRequest[] = [];
      for await (const pullRequest of generator) {
        pullRequests.push(pullRequest);
      }
      expect(pullRequests).lengthOf(25);
      snapshot(pullRequests!);
      req.done();
    });
    it('handles merged pull requests without files', async () => {
      const graphql = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'merged-pull-requests-no-files.json'),
          'utf8'
        )
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.pullRequestIterator('main');
      const pullRequests: PullRequest[] = [];
      for await (const pullRequest of generator) {
        pullRequests.push(pullRequest);
      }
      expect(pullRequests).lengthOf(25);
      snapshot(pullRequests!);
      req.done();
    });
    it('uses REST API if files are not needed', async () => {
      req
        .get(
          '/repos/fake/fake/pulls?base=main&state=closed&sort=updated&direction=desc'
        )
        .reply(200, [
          {
            head: {
              ref: 'feature-branch',
            },
            base: {
              ref: 'main',
            },
            number: 123,
            title: 'some title',
            body: 'some body',
            labels: [{name: 'label 1'}, {name: 'label 2'}],
            merge_commit_sha: 'abc123',
            merged_at: '2022-08-08T19:07:20Z',
          },
          {
            head: {
              ref: 'feature-branch',
            },
            base: {
              ref: 'main',
            },
            number: 124,
            title: 'merged title 2 ',
            body: 'merged body 2',
            labels: [{name: 'label 1'}, {name: 'label 2'}],
            merge_commit_sha: 'abc123',
            merged_at: '2022-08-08T19:07:20Z',
          },
          {
            head: {
              ref: 'feature-branch',
            },
            base: {
              ref: 'main',
            },
            number: 125,
            title: 'closed title',
            body: 'closed body',
            labels: [{name: 'label 1'}, {name: 'label 2'}],
            merge_commit_sha: 'def234',
          },
        ]);
      const generator = github.pullRequestIterator('main', 'MERGED', 30, false);
      const pullRequests: PullRequest[] = [];
      for await (const pullRequest of generator) {
        pullRequests.push(pullRequest);
      }
      expect(pullRequests).lengthOf(2);
      snapshot(pullRequests!);
      req.done();
    });
  });

  describe('commitsSince', () => {
    it('finds commits up until a condition', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is the 2nd most recent
          return commit.sha === 'b29149f890e6f76ee31ed128585744d4c598924c';
        }
      );
      expect(commitsSinceSha.length).to.eql(1);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('paginates through commits', async () => {
      const graphql1 = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since-page-1.json'), 'utf8')
      );
      const graphql2 = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since-page-2.json'), 'utf8')
      );
      req
        .post('/graphql')
        .reply(200, {
          data: graphql1,
        })
        .post('/graphql')
        .reply(200, {
          data: graphql2,
        });
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is on page 2
          return commit.sha === 'c6d9dfb03aa2dbe1abc329592af60713fe28586d';
        }
      );
      expect(commitsSinceSha.length).to.eql(11);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('finds first commit of a multi-commit merge pull request', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // PR #6 was rebase/merged so it has 4 associated commits
          return commit.pullRequest?.number === 6;
        }
      );
      expect(commitsSinceSha.length).to.eql(3);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('limits pagination', async () => {
      const graphql1 = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since-page-1.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql1,
      });
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is on page 2
          return commit.sha === 'c6d9dfb03aa2dbe1abc329592af60713fe28586d';
        },
        {
          maxResults: 10,
        }
      );
      expect(commitsSinceSha.length).to.eql(10);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('returns empty commits if branch does not exist', async () => {
      const graphql = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'commits-since-missing-branch.json'),
          'utf8'
        )
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        _commit => {
          return true;
        }
      );
      expect(commitsSinceSha.length).to.eql(0);
      req.done();
    });

    it('backfills commit files without pull requests', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since.json'), 'utf8')
      );
      req
        .post('/graphql')
        .reply(200, {
          data: graphql,
        })
        .get(
          '/repos/fake/fake/commits/0cda26c2e7776748072ba5a24302474947b3ebbd'
        )
        .reply(200, {files: [{filename: 'abc'}]})
        .get(
          '/repos/fake/fake/commits/c6d9dfb03aa2dbe1abc329592af60713fe28586d'
        )
        .reply(200, {files: [{filename: 'def'}]})
        .get(
          '/repos/fake/fake/commits/c8f1498c92c323bfa8f5ffe84e0ade1c37e4ea6e'
        )
        .reply(200, {files: [{filename: 'ghi'}]});
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is the 2nd most recent
          return commit.sha === 'b29149f890e6f76ee31ed128585744d4c598924c';
        },
        {backfillFiles: true}
      );
      expect(commitsSinceSha.length).to.eql(1);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('backfills commit files for pull requests with lots of files', async () => {
      const graphql = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'commits-since-many-files.json'),
          'utf8'
        )
      );
      req
        .post('/graphql')
        .reply(200, {
          data: graphql,
        })
        .get(
          '/repos/fake/fake/commits/e6daec403626c9987c7af0d97b34f324cd84320a'
        )
        .reply(200, {files: [{filename: 'abc'}]});
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is the 2nd most recent
          return commit.sha === 'b29149f890e6f76ee31ed128585744d4c598924c';
        },
        {backfillFiles: true}
      );
      expect(commitsSinceSha.length).to.eql(1);
      snapshot(commitsSinceSha);
      req.done();
    });

    it('backfills commit files for pull requests rebased and merged', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'commits-since-rebase.json'), 'utf8')
      );
      req
        .post('/graphql')
        .reply(200, {
          data: graphql,
        })
        .get(
          '/repos/fake/fake/commits/b29149f890e6f76ee31ed128585744d4c598924c'
        )
        .reply(200, {files: [{filename: 'abc'}]})
        .get(
          '/repos/fake/fake/commits/27d7d7232e2e312d1380e906984f0823f5decf61'
        )
        .reply(200, {files: [{filename: 'def'}]});
      const targetBranch = 'main';
      const commitsSinceSha = await github.commitsSince(
        targetBranch,
        commit => {
          // this commit is the 3rd most recent
          return commit.sha === '2b4e0b3be2e231cd87cc44c411bd8f84b4587ab5';
        },
        {backfillFiles: true}
      );
      expect(commitsSinceSha.length).to.eql(2);
      expect(commitsSinceSha[0].files).to.eql(['abc']);
      expect(commitsSinceSha[1].files).to.eql(['def']);
      snapshot(commitsSinceSha);
      req.done();
    });
  });

  describe('mergeCommitIterator', () => {
    it('handles merged pull requests without files', async () => {
      const graphql = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'commits-since-no-files.json'),
          'utf8'
        )
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.mergeCommitIterator('main');
      const commits: Commit[] = [];
      for await (const commit of generator) {
        commits.push(commit);
      }
      expect(commits).lengthOf(2);
      snapshot(commits!);
      req.done();
    });
  });

  describe('getCommitFiles', () => {
    it('fetches the list of files', async () => {
      req
        .get('/repos/fake/fake/commits/abc123')
        .reply(200, {files: [{filename: 'abc'}]});
      const files = await github.getCommitFiles('abc123');
      expect(files).to.eql(['abc']);
      req.done();
    });

    it('paginates', async () => {
      req
        .get('/repos/fake/fake/commits/abc123')
        .reply(
          200,
          {files: [{filename: 'abc'}]},
          {
            link: '<https://api.github.com/repos/fake/fake/commits/abc123?page=2>; rel="next", <https://api.github.com/repos/fake/fake/commits/abc123?page=2>; rel="last"',
          }
        )
        .get('/repos/fake/fake/commits/abc123?page=2')
        .reply(200, {files: [{filename: 'def'}]});
      const files = await github.getCommitFiles('abc123');
      expect(files).to.eql(['abc', 'def']);
      req.done();
    });
  });

  describe('releaseIterator', () => {
    it('iterates through releases', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'releases.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.releaseIterator();
      const releases: GitHubRelease[] = [];
      for await (const release of generator) {
        releases.push(release);
      }
      expect(releases).lengthOf(5);
    });

    it('iterates through up to 3 releases', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'releases.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.releaseIterator({maxResults: 3});
      const releases: GitHubRelease[] = [];
      for await (const release of generator) {
        releases.push(release);
      }
      expect(releases).lengthOf(3);
    });

    it('correctly identifies draft releases', async () => {
      const graphql = JSON.parse(
        readFileSync(resolve(fixturesPath, 'releases.json'), 'utf8')
      );
      req.post('/graphql').reply(200, {
        data: graphql,
      });
      const generator = github.releaseIterator();
      let drafts = 0;
      for await (const release of generator) {
        if (release.draft) {
          drafts++;
        }
      }
      expect(drafts).eq(1);
    });

    it('iterates through a result withouth releases', async () => {
      req.post('/graphql').reply(200, {
        data: {
          repository: {
            releases: {
              nodes: [],
              pageInfo: {
                endCursor: null,
                hasNextPage: false,
              },
            },
          },
        },
      });
      const generator = github.releaseIterator();
      const releases: GitHubRelease[] = [];
      for await (const release of generator) {
        releases.push(release);
      }
      expect(releases).lengthOf(0);
    });
  });

  describe('createRelease', () => {
    it('should create a release with a package prefix', async () => {
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(200, {
          id: 123456,
          tag_name: 'v1.2.3',
          draft: false,
          html_url: 'https://github.com/fake/fake/releases/v1.2.3',
          upload_url:
            'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
          target_commitish: 'abc123',
          body: 'Some release notes response.',
        });
      const release = await github.createRelease({
        tag: new TagName(Version.parse('1.2.3')),
        sha: 'abc123',
        notes: 'Some release notes',
      });
      req.done();
      expect(release).to.not.be.undefined;
      expect(release.id).to.eql(123456);
      expect(release.tagName).to.eql('v1.2.3');
      expect(release.sha).to.eql('abc123');
      expect(release.draft).to.be.false;
      expect(release.uploadUrl).to.eql(
        'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}'
      );
      expect(release.notes).to.eql('Some release notes response.');
    });

    it('should raise a DuplicateReleaseError if already_exists', async () => {
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(422, {
          message: 'Validation Failed',
          errors: [
            {
              resource: 'Release',
              code: 'already_exists',
              field: 'tag_name',
            },
          ],
          documentation_url:
            'https://docs.github.com/rest/reference/repos#create-a-release',
        });

      const promise = github.createRelease({
        tag: new TagName(Version.parse('1.2.3')),
        sha: 'abc123',
        notes: 'Some release notes',
      });
      await assert.rejects(promise, error => {
        return (
          error instanceof DuplicateReleaseError &&
          // ensure stack contains calling method
          error.stack?.includes('GitHub.createRelease') &&
          !!error.cause
        );
      });
    });

    it('should raise a RequestError for other validation errors', async () => {
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(422, {
          message: 'Invalid request.\n\n"tag_name" wasn\'t supplied.',
          documentation_url:
            'https://docs.github.com/rest/reference/repos#create-a-release',
        });

      const promise = github.createRelease({
        tag: new TagName(Version.parse('1.2.3')),
        sha: 'abc123',
        notes: 'Some release notes',
      });
      await assert.rejects(promise, error => {
        return (
          error instanceof GitHubAPIError &&
          // ensure stack contains calling method
          error.stack?.includes('GitHub.createRelease') &&
          !!error.cause
        );
      });
    });

    it('should create a draft release', async () => {
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(200, {
          tag_name: 'v1.2.3',
          draft: true,
          html_url: 'https://github.com/fake/fake/releases/v1.2.3',
          upload_url:
            'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
          target_commitish: 'abc123',
        });
      const release = await github.createRelease(
        {
          tag: new TagName(Version.parse('1.2.3')),
          sha: 'abc123',
          notes: 'Some release notes',
        },
        {draft: true}
      );
      req.done();
      expect(release).to.not.be.undefined;
      expect(release.tagName).to.eql('v1.2.3');
      expect(release.sha).to.eql('abc123');
      expect(release.draft).to.be.true;
    });

    for (const {makeLatest, expected} of [
      {makeLatest: undefined, expected: undefined},
      {makeLatest: true, expected: 'true'},
      {makeLatest: false, expected: 'false'},
    ]) {
      it(`should send make_latest ${expected} when makeLatest is ${makeLatest}`, async () => {
        req
          .post('/repos/fake/fake/releases', body => {
            if (expected === undefined) {
              expect(body).to.not.have.property('make_latest');
            } else {
              expect(body.make_latest).to.eql(expected);
            }
            return true;
          })
          .reply(200, {
            tag_name: 'v1.2.3',
            draft: false,
            html_url: 'https://github.com/fake/fake/releases/v1.2.3',
            upload_url:
              'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
            target_commitish: 'abc123',
          });
        const release = await github.createRelease(
          {
            tag: new TagName(Version.parse('1.2.3')),
            sha: 'abc123',
            notes: 'Some release notes',
          },
          {makeLatest}
        );
        req.done();
        expect(release.tagName).to.eql('v1.2.3');
      });
    }

    it('should create a draft release with forced tag', async () => {
      req
        .post('/repos/fake/fake/git/refs', body => {
          expect(body.ref).to.eql('refs/tags/v1.2.3');
          expect(body.sha).to.eql('abc123');
          return true;
        })
        .reply(201, {
          ref: 'refs/tags/v1.2.3',
          object: {
            sha: 'abc123',
          },
        });
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(200, {
          tag_name: 'v1.2.3',
          draft: true,
          html_url: 'https://github.com/fake/fake/releases/v1.2.3',
          upload_url:
            'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
          target_commitish: 'abc123',
        });
      const release = await github.createRelease(
        {
          tag: new TagName(Version.parse('1.2.3')),
          sha: 'abc123',
          notes: 'Some release notes',
        },
        {draft: true, forceTag: true}
      );
      req.done();
      expect(release).to.not.be.undefined;
      expect(release.tagName).to.eql('v1.2.3');
      expect(release.sha).to.eql('abc123');
      expect(release.draft).to.be.true;
    });

    it('should create a draft release with forced tag (already exists)', async () => {
      req
        .post('/repos/fake/fake/git/refs', body => {
          expect(body.ref).to.eql('refs/tags/v1.2.3');
          expect(body.sha).to.eql('abc123');
          return true;
        })
        .reply(422, {
          message: 'Reference already exists',
        });
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(200, {
          tag_name: 'v1.2.3',
          draft: true,
          html_url: 'https://github.com/fake/fake/releases/v1.2.3',
          upload_url:
            'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
          target_commitish: 'abc123',
        });
      const release = await github.createRelease(
        {
          tag: new TagName(Version.parse('1.2.3')),
          sha: 'abc123',
          notes: 'Some release notes',
        },
        {draft: true, forceTag: true}
      );
      req.done();
      expect(release).to.not.be.undefined;
      expect(release.tagName).to.eql('v1.2.3');
      expect(release.sha).to.eql('abc123');
      expect(release.draft).to.be.true;
    });

    it('should create a prerelease release', async () => {
      req
        .post('/repos/fake/fake/releases', body => {
          snapshot(body);
          return true;
        })
        .reply(200, {
          id: 123456,
          tag_name: 'v1.2.3',
          draft: false,
          html_url: 'https://github.com/fake/fake/releases/v1.2.3',
          upload_url:
            'https://uploads.github.com/repos/fake/fake/releases/1/assets{?name,label}',
          target_commitish: 'abc123',
        });
      const release = await github.createRelease(
        {
          tag: new TagName(Version.parse('1.2.3')),
          sha: 'abc123',
          notes: 'Some release notes',
        },
        {prerelease: true}
      );
      req.done();
      expect(release.id).to.eql(123456);
      expect(release.tagName).to.eql('v1.2.3');
      expect(release.sha).to.eql('abc123');
      expect(release.draft).to.be.false;
    });
  });

  describe('commentOnIssue', () => {
    it('can create a comment', async () => {
      const createCommentResponse = JSON.parse(
        readFileSync(
          resolve(fixturesPath, 'create-comment-response.json'),
          'utf8'
        )
      );
      req
        .post('/repos/fake/fake/issues/1347/comments', body => {
          snapshot(body);
          return true;
        })
        .reply(201, createCommentResponse);
      const url = await github.commentOnIssue('This is a comment', 1347);
      expect(url).to.eql(
        'https://github.com/fake/fake/issues/1347#issuecomment-1'
      );
    });

    it('propagates error', async () => {
      req.post('/repos/fake/fake/issues/1347/comments').reply(410, 'Gone');
      let thrown = false;
      try {
        await github.commentOnIssue('This is a comment', 1347);
        fail('should have thrown');
      } catch (err) {
        thrown = true;
        expect((err as GitHubAPIError).status).to.eql(410);
      }
      expect(thrown).to.be.true;
    });
  });

  describe('generateReleaseNotes', () => {
    it('can generate notes with previous tag', async () => {
      req
        .post('/repos/fake/fake/releases/generate-notes', body => {
          snapshot(body);
          return body;
        })
        .reply(200, {
          name: 'Release v1.0.0 is now available!',
          body: '##Changes in Release v1.0.0 ... ##Contributors @monalisa',
        });
      const notes = await github.generateReleaseNotes(
        'v1.2.3',
        'main',
        'v1.2.2'
      );
      expect(notes).to.eql(
        '##Changes in Release v1.0.0 ... ##Contributors @monalisa'
      );
    });
    it('can generate notes without previous tag', async () => {
      req
        .post('/repos/fake/fake/releases/generate-notes', body => {
          snapshot(body);
          return body;
        })
        .reply(200, {
          name: 'Release v1.0.0 is now available!',
          body: '##Changes in Release v1.0.0 ... ##Contributors @monalisa',
        });
      const notes = await github.generateReleaseNotes('v1.2.3', 'main');
      expect(notes).to.eql(
        '##Changes in Release v1.0.0 ... ##Contributors @monalisa'
      );
    });
  });

  describe('createPullRequest', () => {
    it('should not call getPullRequest when no code changes detected', async () => {
      const createPullRequestStub = sandbox
        .stub(codeSuggester, 'createPullRequest')
        .resolves(0);
      const getPullRequestStub = sandbox.stub(github, 'getPullRequest');

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pullRequest = await (github as any).createPullRequest(
        {
          headBranchName: 'release-please--branches--main',
          baseBranchName: 'main',
          title: 'Release v1.0.0',
          body: 'Release body',
          labels: ['release-please'],
        },
        'main',
        'commit message',
        []
      );

      expect(pullRequest.number).to.eql(0);
      sinon.assert.calledOnce(createPullRequestStub);
      sinon.assert.notCalled(getPullRequestStub);
    });
  });

  describe('buildChangeSet', () => {
    it('should merge updates for the same file', async () => {
      const manifestPath = '.release-please-manifest.json';
      const initialContent = JSON.stringify(
        {
          path1: '1.0.0',
          path2: '2.0.0',
        },
        null,
        2
      );
      sandbox
        .stub(github, 'getFileContentsOnBranch')
        .withArgs(manifestPath, 'main')
        .resolves({
          sha: 'abc123',
          content: Buffer.from(initialContent).toString('base64'),
          parsedContent: initialContent,
          mode: '100644',
        });

      const updates = [
        {
          path: manifestPath,
          createIfMissing: false,
          updater: new ReleasePleaseManifest({
            version: Version.parse('1.1.0'),
            versionsMap: new Map([['path1', Version.parse('1.1.0')]]),
          }),
        },
        {
          path: manifestPath,
          createIfMissing: false,
          updater: new ReleasePleaseManifest({
            version: Version.parse('1.1.0'),
            versionsMap: new Map(),
          }),
        },
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const changes = await (github as any).buildChangeSet(updates, 'main');

      expect(changes).to.not.be.undefined;
      expect(changes!.size).to.eql(1);
      const updatedContent = changes!.get(manifestPath)!.content;
      const expectedContent = JSON.stringify(
        {
          path1: '1.1.0',
          path2: '2.0.0',
        },
        null,
        2
      );
      expect(updatedContent).to.eql(expectedContent);
    });
  });

  describe('createFileOnNewBranch', () => {
    it('forks a new branch if the branch does not exist', async () => {
      req = req
        .get('/repos/fake/fake/git/ref/heads%2Fbase-branch')
        .reply(200, {
          object: {
            sha: 'abc123',
          },
        })
        .get('/repos/fake/fake/git/ref/heads%2Fnew-branch')
        .reply(404)
        .post('/repos/fake/fake/git/refs', body => {
          expect(body.ref).to.eql('refs/heads/new-branch');
          expect(body.sha).to.eql('abc123');
          return body;
        })
        .reply(201, {
          object: {sha: 'abc123'},
        })
        .put('/repos/fake/fake/contents/new-file.txt', body => {
          expect(body.message).to.eql('Saving release notes');
          expect(body.branch).to.eql('new-branch');
          expect(Buffer.from(body.content, 'base64').toString('utf-8')).to.eql(
            'some contents'
          );
          return body;
        })
        .reply(201, {
          content: {
            html_url: 'https://github.com/fake/fake/blob/new-file.txt',
          },
        });
      const url = await github.createFileOnNewBranch(
        'new-file.txt',
        'some contents',
        'new-branch',
        'base-branch'
      );
      expect(url).to.eql('https://github.com/fake/fake/blob/new-file.txt');
    });
    it('reuses an existing branch', async () => {
      req = req
        .get('/repos/fake/fake/git/ref/heads%2Fbase-branch')
        .reply(200, {
          object: {
            sha: 'abc123',
          },
        })
        .get('/repos/fake/fake/git/ref/heads%2Fnew-branch')
        .reply(200, {
          object: {
            sha: 'def234',
          },
        })
        .patch('/repos/fake/fake/git/refs/heads%2Fnew-branch', body => {
          expect(body.force).to.be.true;
          expect(body.sha).to.eql('abc123');
          return body;
        })
        .reply(200, {
          object: {sha: 'abc123'},
        })
        .put('/repos/fake/fake/contents/new-file.txt', body => {
          expect(body.message).to.eql('Saving release notes');
          expect(body.branch).to.eql('new-branch');
          expect(Buffer.from(body.content, 'base64').toString('utf-8')).to.eql(
            'some contents'
          );
          return body;
        })
        .reply(201, {
          content: {
            html_url: 'https://github.com/fake/fake/blob/new-file.txt',
          },
        });
      const url = await github.createFileOnNewBranch(
        'new-file.txt',
        'some contents',
        'new-branch',
        'base-branch'
      );
      expect(url).to.eql('https://github.com/fake/fake/blob/new-file.txt');
    });
  });

  describe('updatePullRequest', () => {
    it('handles a PR body that is too big', async () => {
      req = req.patch('/repos/fake/fake/pulls/123').reply(200, {
        number: 123,
        title: 'updated-title',
        body: 'updated body',
        labels: [],
        head: {
          ref: 'abc123',
        },
        base: {
          ref: 'def234',
        },
      });
      const pullRequest = {
        title: PullRequestTitle.ofTargetBranch('main'),
        body: new PullRequestBody(mockReleaseData(1000), {useComponents: true}),
        labels: [],
        headRefName: 'release-please--branches--main',
        draft: false,
        updates: [],
      };
      const pullRequestOverflowHandler = new MockPullRequestOverflowHandler();
      const handleOverflowStub = sandbox
        .stub(pullRequestOverflowHandler, 'handleOverflow')
        .resolves('overflow message');
      await github.updatePullRequest(123, pullRequest, 'main', {
        pullRequestOverflowHandler,
      });
      sinon.assert.calledOnce(handleOverflowStub);
      req.done();
    });
  });

  describe('graphqlRequest backoff', () => {
    let clock: sinon.SinonFakeTimers;
    let realSetInterval: typeof setInterval;
    let realClearInterval: typeof clearInterval;
    beforeEach(() => {
      realSetInterval = global.setInterval;
      realClearInterval = global.clearInterval;
      clock = sandbox.useFakeTimers();
    });

    afterEach(() => {
      clock.restore();
    });

    it('should halve the pagination size on 502 error retries, and force to 1 on the last attempt', async () => {
      let attempt = 0;
      req = nock('https://api.github.com')
        .post('/graphql')
        .times(6)
        .reply((_uri, requestBody: any) => {
          attempt++;
          const body =
            typeof requestBody === 'string'
              ? JSON.parse(requestBody)
              : requestBody;
          if (attempt === 1) expect(body.variables.num).to.eql(100);
          if (attempt === 2) expect(body.variables.num).to.eql(50);
          if (attempt === 3) expect(body.variables.num).to.eql(25);
          if (attempt === 4) expect(body.variables.num).to.eql(12);
          if (attempt === 5) expect(body.variables.num).to.eql(6);
          if (attempt === 6) expect(body.variables.num).to.eql(1);
          return [502, 'Bad Gateway'];
        });

      const promise = github.commitsSince('main', () => false, {
        batchSize: 100,
      });

      const tickInterval = realSetInterval(() => {
        clock.tick(10000);
      }, 10);

      await assert.rejects(promise, (error: Error) => {
        return error instanceof GitHubAPIError && error.status === 502;
      });
      realClearInterval(tickInterval);
      req.done();
    });

    it('should retry a transient GraphQL error returned with HTTP 200', async () => {
      let attempt = 0;
      req = nock('https://api.github.com')
        .post('/graphql')
        .times(2)
        .reply(() => {
          attempt++;
          if (attempt === 1) {
            return [
              200,
              {
                data: null,
                errors: [
                  {message: 'Something went wrong while executing your query.'},
                ],
              },
            ];
          }
          return [
            200,
            {
              data: {
                repository: {
                  ref: {
                    target: {
                      history: {
                        nodes: [],
                        pageInfo: {hasNextPage: false, endCursor: null},
                      },
                    },
                  },
                },
              },
            },
          ];
        });

      const promise = github.commitsSince('main', () => false, {
        batchSize: 100,
      });
      const tickInterval = realSetInterval(() => {
        clock.tick(10000);
      }, 10);
      try {
        await promise;
      } finally {
        realClearInterval(tickInterval);
      }
      expect(attempt).to.equal(2);
      req.done();
    });

    for (const status of [500, 503, 504]) {
      it(`should retry a transient HTTP ${status} GraphQL error`, async () => {
        let attempt = 0;
        req = nock('https://api.github.com')
          .post('/graphql')
          .times(2)
          .reply(() => {
            attempt++;
            if (attempt === 1) {
              return [status, {message: 'Server Error'}];
            }
            return [
              200,
              {
                data: {
                  repository: {
                    ref: {
                      target: {
                        history: {
                          nodes: [],
                          pageInfo: {hasNextPage: false, endCursor: null},
                        },
                      },
                    },
                  },
                },
              },
            ];
          });

        const promise = github.commitsSince('main', () => false, {
          batchSize: 100,
        });
        const tickInterval = realSetInterval(() => {
          clock.tick(10000);
        }, 10);
        try {
          await promise;
        } finally {
          realClearInterval(tickInterval);
        }
        expect(attempt).to.equal(2);
        req.done();
      });
    }

    it('should not retry a GraphQL error that is not transient', async () => {
      let attempt = 0;
      req = nock('https://api.github.com')
        .post('/graphql')
        .reply(() => {
          attempt++;
          return [
            200,
            {
              data: null,
              errors: [{message: "Field 'foo' doesn't exist on type 'Query'"}],
            },
          ];
        });

      let thrown: unknown;
      try {
        await github.commitsSince('main', () => false, {batchSize: 100});
      } catch (err) {
        thrown = err;
      }
      expect(thrown).to.not.be.undefined;
      expect(attempt).to.equal(1);
      req.done();
    });
  });

  describe('isTransientGraphqlError', () => {
    for (const status of [500, 502, 503, 504]) {
      it(`should treat HTTP ${status} as transient`, () => {
        expect(isTransientGraphqlError({status})).to.be.true;
      });
    }

    for (const status of [401, 403, 404, 422, 429]) {
      it(`should not treat HTTP ${status} as transient`, () => {
        expect(isTransientGraphqlError({status})).to.be.false;
      });
    }

    it('should treat the known GraphQL error messages as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {message: 'Something went wrong while executing your query.'},
          ],
        })
      ).to.be.true;
      expect(
        isTransientGraphqlError({
          errors: [{message: "We couldn't respond to your request in time."}],
        })
      ).to.be.true;
    });

    it('should not treat other GraphQL errors as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: [{message: "Field 'foo' doesn't exist on type 'Query'"}],
        })
      ).to.be.false;
    });

    it('should not treat empty or odd input as transient', () => {
      expect(isTransientGraphqlError(undefined)).to.be.false;
      expect(isTransientGraphqlError(null)).to.be.false;
      expect(isTransientGraphqlError(new Error('boom'))).to.be.false;
      expect(isTransientGraphqlError({errors: []})).to.be.false;
      expect(isTransientGraphqlError({errors: [{}]})).to.be.false;
    });

    it('should not treat a mixed response as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {message: 'Something went wrong while executing your query.'},
            {message: 'Resource not accessible by integration'},
          ],
        })
      ).to.be.false;
    });

    it('should not treat a permanent error quoting a transient phrase as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {
              message:
                'Variable $q is invalid: "Something went wrong while executing your query" is not allowed',
            },
          ],
        })
      ).to.be.false;
      expect(
        isTransientGraphqlError({
          errors: [
            {
              message:
                "Parse error near We couldn't respond to your request in time",
            },
          ],
        })
      ).to.be.false;
    });

    it('should treat all-transient errors as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {message: 'Something went wrong while executing your query.'},
            {
              message:
                "We couldn't respond to your request in time. Sorry about that.",
            },
          ],
        })
      ).to.be.true;
    });

    it('should accept a curly apostrophe in the timeout message', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {message: 'We couldn\u2019t respond to your request in time.'},
          ],
        })
      ).to.be.true;
    });

    it('should accept real messages with a request ID suffix and padding', () => {
      expect(
        isTransientGraphqlError({
          errors: [
            {
              message:
                ' Something went wrong while executing your query. Please include `ABCD:1234` when reporting this issue.',
            },
          ],
        })
      ).to.be.true;
    });

    it('should not treat non-object error entries as transient', () => {
      expect(
        isTransientGraphqlError({
          errors: ['Something went wrong while executing your query.'],
        })
      ).to.be.false;
      expect(isTransientGraphqlError({errors: [null]})).to.be.false;
      expect(isTransientGraphqlError({errors: [{message: 42}]})).to.be.false;
    });
  });
});
