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

import {describe, it} from 'mocha';

import {expect} from 'chai';
import {
  parseConventionalCommits,
  removePullRequestOverrides,
  ConventionalCommit,
} from '../src/commit';
import {buildCommitFromFixture, buildMockCommit} from './helpers';

describe('parseConventionalCommits', () => {
  it('can parse plain commit messages', async () => {
    const commits = [
      buildMockCommit('feat: some feature'),
      buildMockCommit('fix: some bugfix'),
      buildMockCommit('docs: some documentation'),
    ];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(3);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].scope).is.null;
    expect(conventionalCommits[1].type).to.equal('fix');
    expect(conventionalCommits[1].scope).is.null;
    expect(conventionalCommits[2].type).to.equal('docs');
    expect(conventionalCommits[2].scope).is.null;
  });

  it('can parse a breaking change', async () => {
    const commits = [buildMockCommit('fix!: some breaking fix')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('fix');
    expect(conventionalCommits[0].scope).is.null;
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes).lengthOf(1);
    expect(conventionalCommits[0].notes[0].title).to.equal('BREAKING CHANGE');
    expect(conventionalCommits[0].notes[0].text).to.equal('some breaking fix');
  });

  it('can parse multiple commit messages from a single commit', async () => {
    const commits = [buildCommitFromFixture('multiple-messages')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(2);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].scope).is.null;
    expect(conventionalCommits[1].type).to.equal('fix');
    expect(conventionalCommits[1].scope).is.null;
  });

  it('can parse multiple commit messages requires 2 line breaks', async () => {
    const commits = [buildCommitFromFixture('dependabot')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('fix');
    expect(conventionalCommits[0].scope).is.null;
  });

  it('handles BREAKING CHANGE body', async () => {
    const commits = [buildCommitFromFixture('breaking-body')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('feat');
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes).lengthOf(1);
    expect(conventionalCommits[0].notes[0].title).to.eql('BREAKING CHANGE');
    expect(conventionalCommits[0].notes[0].text).to.eql(
      'this is actually a breaking change'
    );
  });

  it('links bugs', async () => {
    const commits = [buildCommitFromFixture('bug-link')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('fix');
    expect(conventionalCommits[0].breaking).to.be.false;
    expect(conventionalCommits[0].references).lengthOf(1);
    expect(conventionalCommits[0].references[0].prefix).to.eql('#');
    expect(conventionalCommits[0].references[0].issue).to.eql('123');
    expect(conventionalCommits[0].references[0].action).to.eql('Fixes');
  });

  it('captures git trailers', async () => {
    const commits = [buildCommitFromFixture('git-trailers-with-breaking')];
    const conventionalCommits = parseConventionalCommits(commits);
    // the parser detects git trailers as extra semantic commits
    // expect(conventionalCommits).lengthOf(1);
    const mainCommit = conventionalCommits.find(
      conventionalCommit => conventionalCommit.bareMessage === 'some fix'
    );
    expect(mainCommit).to.not.be.undefined;
    expect(mainCommit!.type).to.eql('fix');
    expect(mainCommit!.breaking).to.be.true;
    expect(mainCommit!.notes).lengthOf(1);
    expect(mainCommit!.notes[0].title).to.eql('BREAKING CHANGE');
    expect(mainCommit!.notes[0].text).to.eql(
      'this is actually a breaking change'
    );
  });

  it('parses meta commits', async () => {
    const commits = [buildCommitFromFixture('meta')];
    const conventionalCommits = parseConventionalCommits(commits);
    const fixCommit1 = conventionalCommits.find(
      conventionalCommit => conventionalCommit.bareMessage === 'fixes bug #733'
    );
    expect(fixCommit1).to.not.be.undefined;
    expect(fixCommit1!.type).to.eql('fix');
    expect(fixCommit1!.scope).to.be.null;
    const fixCommit2 = conventionalCommits.find(
      conventionalCommit =>
        conventionalCommit.bareMessage === 'fixes security center.'
    );
    expect(fixCommit2).to.not.be.undefined;
    expect(fixCommit2!.type).to.eql('fix');
    expect(fixCommit2!.scope).to.eql('securitycenter');
    const featCommit = conventionalCommits.find(
      conventionalCommit =>
        conventionalCommit.bareMessage === 'migrate microgenerator'
    );
    expect(featCommit).to.not.be.undefined;
    expect(featCommit!.breaking).to.be.true;
    expect(featCommit!.type).to.eql('feat');
    expect(featCommit!.scope).to.eql('recaptchaenterprise');
  });

  it('includes multi-line breaking changes', async () => {
    const commits = [buildCommitFromFixture('multi-line-breaking-body')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes).lengthOf(1);
    expect(conventionalCommits[0].notes[0].text).includes('second line');
    expect(conventionalCommits[0].notes[0].text).includes('third line');
  });

  it('supports additional markdown for breaking change, if prefixed with list', async () => {
    const commits = [buildCommitFromFixture('multi-line-breaking-body-list')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes).lengthOf(1);
    expect(conventionalCommits[0].notes[0].text).includes('deleted API foo');
    expect(conventionalCommits[0].notes[0].text).includes('deleted API bar');
  });

  it('does not include content two newlines after BREAKING CHANGE', async () => {
    const commits = [buildCommitFromFixture('breaking-body-content-after')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].message).not.include('I should be removed');
  });

  it('parses multiple commits from a single message', async () => {
    const commits = [buildCommitFromFixture('multiple-commits-single-message')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(3);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].scope).is.null;
    expect(conventionalCommits[1].type).to.equal('fix');
    expect(conventionalCommits[1].scope).to.equal('utils');
    expect(conventionalCommits[2].type).to.equal('feat');
    expect(conventionalCommits[2].scope).to.equal('utils');
  });

  // Refs: #1257
  it('removes content before and after BREAKING CHANGE in body', async () => {
    const commits = [buildCommitFromFixture('1257-breaking-change')];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes[0].text).to.equal('my comment');
  });

  it('handles Release-As footers', async () => {
    const commits = [buildCommitFromFixture('release-as')];
    const conventionalCommits = parseConventionalCommits(commits);
    const metaCommit = conventionalCommits.find(
      conventionalCommit => conventionalCommit.bareMessage === 'correct release'
    );
    expect(metaCommit).to.not.be.undefined;
    expect(metaCommit!.breaking).to.be.false;
    expect(metaCommit!.notes).lengthOf(1);
    expect(metaCommit!.notes[0].title).to.eql('RELEASE AS');
    expect(metaCommit!.notes[0].text).to.eql('v3.0.0');
  });

  it('can override the commit message from BEGIN_COMMIT_OVERRIDE body', async () => {
    const commit = buildMockCommit('chore: some commit');
    const body = 'BEGIN_COMMIT_OVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE';
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'chore: some commit',
      labels: [],
      files: [],
      body,
    };

    const conventionalCommits = parseConventionalCommits([commit]);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('fix');
    expect(conventionalCommits[0].bareMessage).to.eql('some fix');
  });

  it('can override the commit message from BEGIN_COMMIT_OVERRIDE body with a meta commit', async () => {
    const commit = buildMockCommit('chore: some commit');
    const body =
      'BEGIN_COMMIT_OVERRIDE\nfix: some fix\n\nfeat: another feature\nEND_COMMIT_OVERRIDE';
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'chore: some commit',
      labels: [],
      files: [],
      body,
    };

    const conventionalCommits = parseConventionalCommits([commit]);
    expect(conventionalCommits).lengthOf(2);
    expect(conventionalCommits[0].type).to.eql('fix');
    expect(conventionalCommits[0].bareMessage).to.eql('some fix');
    expect(conventionalCommits[1].type).to.eql('feat');
    expect(conventionalCommits[1].bareMessage).to.eql('another feature');
  });

  it('ignores BEGIN_COMMIT_OVERRIDE without END_COMMIT_OVERRIDE', async () => {
    const commit = buildMockCommit('feat: add something');
    const body =
      '#65 was overridden with `BEGIN_COMMIT_OVERRIDE` and #71 was closed.';
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'feat: add something',
      labels: [],
      files: [],
      body,
    };
    const warnings: string[] = [];
    const logger = {
      error: () => {},
      warn: (msg: unknown) => {
        warnings.push(String(msg));
      },
      info: () => {},
      debug: () => {},
      trace: () => {},
    };

    const conventionalCommits = parseConventionalCommits([commit], logger);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('feat');
    expect(conventionalCommits[0].bareMessage).to.eql('add something');
    expect(warnings).lengthOf(1);
    expect(warnings[0]).to.include('BEGIN_COMMIT_OVERRIDE');
  });

  it('uses the override block after a BEGIN_COMMIT_OVERRIDE mention', async () => {
    const commit = buildMockCommit('chore: some commit');
    const body =
      'We discussed BEGIN_COMMIT_OVERRIDE earlier.\n' +
      'BEGIN_COMMIT_OVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE';
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'chore: some commit',
      labels: [],
      files: [],
      body,
    };

    const conventionalCommits = parseConventionalCommits([commit]);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('fix');
    expect(conventionalCommits[0].bareMessage).to.eql('some fix');
  });

  it('uses a later override block after an empty one', async () => {
    const commit = buildMockCommit('chore: some commit');
    const body =
      'END_COMMIT_OVERRIDE\n' +
      'BEGIN_COMMIT_OVERRIDE\nEND_COMMIT_OVERRIDE\n' +
      'BEGIN_COMMIT_OVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE';
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'chore: some commit',
      labels: [],
      files: [],
      body,
    };

    const conventionalCommits = parseConventionalCommits([commit]);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('fix');
    expect(conventionalCommits[0].bareMessage).to.eql('some fix');
  });

  it('falls back to the commit message when the override is unusable', async () => {
    const bodies = [
      // An unclosed override no longer applies.
      'BEGIN_COMMIT_OVERRIDE\nfix: some fix',
      // Markers mentioned as a pair in prose are not a real block.
      'Use BEGIN_COMMIT_OVERRIDE ... END_COMMIT_OVERRIDE to override.',
      // An empty block carries no message.
      'BEGIN_COMMIT_OVERRIDE\nEND_COMMIT_OVERRIDE',
    ];
    for (const body of bodies) {
      const commit = buildMockCommit('feat: add something');
      commit.pullRequest = {
        headBranchName: 'fix-something',
        baseBranchName: 'main',
        number: 123,
        title: 'feat: add something',
        labels: [],
        files: [],
        body,
      };
      const warnings: string[] = [];
      const logger = {
        error: () => {},
        warn: (msg: unknown) => {
          warnings.push(String(msg));
        },
        info: () => {},
        debug: () => {},
        trace: () => {},
      };

      const conventionalCommits = parseConventionalCommits([commit], logger);
      expect(conventionalCommits).lengthOf(1);
      expect(conventionalCommits[0].type).to.eql('feat');
      expect(conventionalCommits[0].bareMessage).to.eql('add something');
      expect(warnings).lengthOf(1);
      expect(warnings[0]).to.include('#123');
    }
  });

  it('handles commits with nested parentheses in body', async () => {
    const commits = [
      buildMockCommit(
        'feat: something\n\nFoo.Bar(baz(abc)). Some trailing text.'
      ),
      buildMockCommit('fix(a(b)): invalid nested scope in header is ignored'),
    ];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].bareMessage).to.equal('something');
  });

  it('handles wrapped function calls with unclosed parentheses in body', async () => {
    const message = [
      'feat(parser): handle wrapped function calls',
      '',
      'Body wraps a call:',
      'computeValue(longArgumentName',
      '= true)',
      'so the upstream parser throws on the unmatched paren.',
    ].join('\n');
    const commits = [buildMockCommit(message)];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].scope).to.equal('parser');
    expect(conventionalCommits[0].bareMessage).to.equal(
      'handle wrapped function calls'
    );
    expect(conventionalCommits[0].breaking).to.be.false;
  });

  it('preserves footers and BREAKING CHANGE notes when body has nested parentheses', async () => {
    const message = [
      'fix(generator): use .jsdoc.json with build/esm/src in ESM template',
      '',
      'Reads the file as text and parses it with',
      '`JSON.parse(stripJsonComments(...))`. Generating `.jsdoc.cjs` failed.',
      '',
      'BREAKING CHANGE: `.jsdoc.cjs` is no longer generated',
      'Fixes #9523',
    ].join('\n');
    const commits = [buildMockCommit(message)];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('fix');
    expect(conventionalCommits[0].scope).to.equal('generator');
    expect(conventionalCommits[0].breaking).to.be.true;
    expect(conventionalCommits[0].notes).lengthOf(1);
    expect(conventionalCommits[0].notes[0].title).to.equal('BREAKING CHANGE');
    expect(conventionalCommits[0].notes[0].text).to.equal(
      '`.jsdoc.cjs` is no longer generated'
    );
    expect(conventionalCommits[0].references).lengthOf(1);
    expect(conventionalCommits[0].references[0].issue).to.equal('9523');
  });

  it('handles a GitHub squash merge commit with nested parentheses inside squashed comments in the body', async () => {
    const squashCommitMessage =
      'feat(scope): some message (#123)\n\n' +
      '* refactor(subscope): first squashed change\n\n' +
      'Some details here.\n\n' +
      '* refactor(subscope): second squashed change\n\n' +
      'Foo.Bar(baz(abc)). More details.';

    const commits = [buildMockCommit(squashCommitMessage)];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[0].scope).to.equal('scope');
  });

  it('handles a squash merge with split commits that contain a nested parenthesis commit', async () => {
    const squashSplitMessage =
      'feat(scope): some message (#123)\n\n' +
      'refactor(subscope): first squashed change\n\n' +
      'Some details here.\n\n' +
      'refactor(subscope): second squashed change\n\n' +
      'Foo.Bar(baz(abc)). More details.';

    const commits = [buildMockCommit(squashSplitMessage)];
    const conventionalCommits = parseConventionalCommits(commits);
    expect(conventionalCommits).lengthOf(3);
    expect(conventionalCommits[0].type).to.equal('feat');
    expect(conventionalCommits[1].type).to.equal('refactor');
    expect(conventionalCommits[2].type).to.equal('refactor');
  });

  it('handles a special commit separator', async () => {
    const commits = [buildCommitFromFixture('multiple-commits-with-separator')];
    const conventionalCommits = parseConventionalCommits(commits);
    let commit = assertHasCommit(
      conventionalCommits,
      'annotating some fields as REQUIRED'
    );
    expect(commit.type).to.eql('fix');
    commit = assertHasCommit(
      conventionalCommits,
      'include metadata file, add exclusions for samples to handwritten libraries'
    );
    expect(commit.type).to.eql('docs');
    expect(commit.scope).to.eql('samples');
    commit = assertHasCommit(
      conventionalCommits,
      'add flag to distinguish autogenerated libs with a handwritten layer'
    );
    expect(commit.type).to.eql('build');
    commit = assertHasCommit(
      conventionalCommits,
      'update v2.14.1 gapic-generator-typescript'
    );
    expect(commit.type).to.eql('chore');
  });

  it('handles commit author info', async () => {
    const commit = buildMockCommit('chore: some commit');
    commit.author = {
      name: 'Foo',
      email: 'foo@example.com',
      username: 'foo',
    };

    const conventionalCommits = parseConventionalCommits([commit]);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('chore');
    expect(conventionalCommits[0].author).to.not.be.undefined;
    expect(conventionalCommits[0].author?.name).to.eql('Foo');
    expect(conventionalCommits[0].author?.email).to.eql('foo@example.com');
    expect(conventionalCommits[0].author?.username).to.eql('foo');
  });

  // it('ignores reverted commits', async () => {
  //   const commits = [
  //     {sha: 'sha1', message: 'feat: some feature', files: ['path1/file1.txt']},
  //     {
  //       sha: 'sha2',
  //       message: 'revert: feat: some feature\nThe reverts commit sha1.\n',
  //       files: ['path1/file1.rb'],
  //     },
  //     {
  //       sha: 'sha3',
  //       message: 'docs: some documentation',
  //       files: ['path1/file1.java'],
  //     },
  //   ];
  //   const conventionalCommits = parseConventionalCommits(commits);
  //   expect(conventionalCommits).lengthOf(1);
  //   expect(conventionalCommits[0].type).to.equal('docs');
  //   expect(conventionalCommits[0].scope).is.null;
  // });
});

describe('removePullRequestOverrides', () => {
  function commitWithBody(body: string) {
    const commit = buildMockCommit('chore: some commit');
    commit.pullRequest = {
      headBranchName: 'fix-something',
      baseBranchName: 'main',
      number: 123,
      title: 'chore: some commit',
      labels: [],
      files: [],
      body,
    };
    return commit;
  }

  it('returns a commit without a pull request unchanged', () => {
    const commit = buildMockCommit('chore: some commit');
    expect(removePullRequestOverrides(commit)).to.equal(commit);
  });

  it('returns a commit without override sections unchanged', () => {
    const commit = commitWithBody('Some description');
    expect(removePullRequestOverrides(commit)).to.equal(commit);
  });

  it('removes a commit override section', () => {
    const commit = commitWithBody(
      'Before\nBEGIN_COMMIT_OVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE\nAfter'
    );
    const result = removePullRequestOverrides(commit);
    expect(result.pullRequest!.body).to.eql('Before\n\nAfter');
    const conventionalCommits = parseConventionalCommits([result]);
    expect(conventionalCommits).lengthOf(1);
    expect(conventionalCommits[0].type).to.eql('chore');
    expect(conventionalCommits[0].bareMessage).to.eql('some commit');
  });

  it('removes a version override section', () => {
    const commit = commitWithBody(
      'BEGIN_VERSION_OVERRIDE\nClient1: 1.3.0\nEND_VERSION_OVERRIDE'
    );
    expect(removePullRequestOverrides(commit).pullRequest!.body).to.eql('');
  });

  it('removes every section, including one without an end marker', () => {
    const commit = commitWithBody(
      'BEGIN_COMMIT_OVERRIDE\nfix: one\nEND_COMMIT_OVERRIDE\nBetween\nBEGIN_COMMIT_OVERRIDE\nfix: two'
    );
    expect(removePullRequestOverrides(commit).pullRequest!.body).to.eql(
      '\nBetween\n'
    );
  });

  it('removes a marker that is formed by removing a section', () => {
    const bodies = [
      // removing the inner commit section joins the text around it
      'BEGIN_COMMIT_BEGIN_COMMIT_OVERRIDEEND_COMMIT_OVERRIDEOVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE',
      // removing the version section joins the text around it
      'BEGIN_COMMIT_BEGIN_VERSION_OVERRIDEEND_VERSION_OVERRIDEOVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE',
      'BEGIN_VERSION_BEGIN_COMMIT_OVERRIDEEND_COMMIT_OVERRIDEOVERRIDE\nClient1: 1.3.0\nEND_VERSION_OVERRIDE',
    ];
    for (const body of bodies) {
      const result = removePullRequestOverrides(commitWithBody(body));
      expect(result.pullRequest!.body).to.not.include('BEGIN_COMMIT_OVERRIDE');
      expect(result.pullRequest!.body).to.not.include('BEGIN_VERSION_OVERRIDE');
      const conventionalCommits = parseConventionalCommits([result]);
      expect(conventionalCommits).lengthOf(1);
      expect(conventionalCommits[0].bareMessage).to.eql('some commit');
    }
  });

  it('does not modify the input commit', () => {
    const body = 'BEGIN_COMMIT_OVERRIDE\nfix: some fix\nEND_COMMIT_OVERRIDE';
    const commit = commitWithBody(body);
    removePullRequestOverrides(commit);
    expect(commit.pullRequest!.body).to.eql(body);
  });
});

function assertHasCommit(
  commits: ConventionalCommit[],
  bareMessage: string
): ConventionalCommit {
  const found = commits.find(commit =>
    commit.bareMessage.includes(bareMessage)
  );
  expect(found, `commit with message: '${bareMessage}'`).to.not.be.undefined;
  return found!;
}
