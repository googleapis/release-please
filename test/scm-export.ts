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

import {describe, it} from 'mocha';
import {expect} from 'chai';
import type {
  Scm,
  ScmChangeSet,
  ScmCreatePullRequestOptions,
  ScmFileDiff,
  ScmRelease,
  ScmTag,
} from '../src/index';

describe('index exports', () => {
  it('exports the Scm interface and its result/option types', () => {
    // Type-only surface: these assignments only compile if the types are
    // exported from the package root (src/index.ts).
    const diff: ScmFileDiff = {
      mode: '100644',
      content: null,
      originalContent: null,
    };
    const changeSet: ScmChangeSet = new Map([['a.txt', diff]]);
    const tag: ScmTag = {name: 'v1.0.0', sha: 'abc123'};
    const release: ScmRelease = {
      id: 1,
      tagName: 'v1.0.0',
      sha: 'abc123',
      url: 'https://example.com/releases/1',
    };
    const options: ScmCreatePullRequestOptions = {draft: true};
    // An Scm implementation must be assignable to the exported interface.
    const scm: Scm = undefined as unknown as Scm;

    expect(changeSet.get('a.txt')).to.deep.equal(diff);
    expect(tag).to.include({name: 'v1.0.0', sha: 'abc123'});
    expect(release.tagName).to.equal('v1.0.0');
    expect(options.draft).to.be.true;
    expect(scm).to.be.undefined;
  });
});
