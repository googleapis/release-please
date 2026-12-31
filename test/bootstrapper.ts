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
import * as sinon from 'sinon';
import {expect} from 'chai';
import {Bootstrapper} from '../src/bootstrapper';
import {GitHub} from '../src/github';
import {assertHasUpdate} from './helpers';
import {ReleasePleaseManifest} from '../src/updaters/release-please-manifest';
import {ReleasePleaseConfig} from '../src/updaters/release-please-config';
import * as snapshot from 'snap-shot-it';
import {compileCommitHeaderPattern} from '../src/commit';

const sandbox = sinon.createSandbox();

describe('Bootstrapper', () => {
  let github: GitHub;
  beforeEach(async () => {
    github = await GitHub.create({
      owner: 'fake-owner',
      repo: 'fake-repo',
      defaultBranch: 'main',
      token: 'fake-token',
    });
  });
  afterEach(() => {
    sandbox.restore();
  });
  it('should open a PR', async () => {
    const expectedTitle = 'chore: bootstrap releases for path: .';
    const expectedHeadBranchName = 'release-please/bootstrap/default';
    const createPullRequestStub = sinon
      .stub(github, 'createPullRequest')
      .resolves({
        headBranchName: expectedHeadBranchName,
        baseBranchName: 'main',
        title: expectedTitle,
        body: 'body',
        files: [],
        labels: [],
        number: 123,
      });

    const bootstapper = new Bootstrapper(github, 'main');
    const pullRequest = await bootstapper.bootstrap('.', {
      releaseType: 'node',
    });
    expect(pullRequest.number).to.eql(123);
    sinon.assert.calledOnceWithExactly(
      createPullRequestStub,
      sinon.match({
        headBranchName: expectedHeadBranchName,
        baseBranchName: 'main',
      }),
      'main',
      expectedTitle,
      sinon.match.array,
      sinon.match.any
    );
    const updates = createPullRequestStub.firstCall.args[3];
    assertHasUpdate(
      updates,
      '.release-please-manifest.json',
      ReleasePleaseManifest
    );
    const update = assertHasUpdate(
      updates,
      'release-please-config.json',
      ReleasePleaseConfig
    );
    expect(update.createIfMissing).to.be.true;
    const newContent = update.updater.updateContent(undefined);
    snapshot(newContent);
  });
  it('writes the commit header pattern to the config', () => {
    const pattern = String.raw`^\[[A-Z]+-\d+\] (?<type>\w+): (?<subject>.+)$`;
    const updater = new ReleasePleaseConfig('.', {
      releaseType: 'simple',
      commitHeaderPattern: compileCommitHeaderPattern(pattern),
    });
    const config = JSON.parse(updater.updateContent(''));
    expect(config.packages['.']['commit-header-pattern']).to.eql(pattern);
  });
});
