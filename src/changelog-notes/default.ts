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

import {
  ChangelogSection,
  ChangelogNotes,
  BuildNotesOptions,
} from '../changelog-notes';
import {ConventionalCommit} from '../commit';
import {Version} from '../version';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const conventionalChangelogWriter = require('conventional-changelog-writer');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const presetFactory = require('conventional-changelog-conventionalcommits');
const DEFAULT_HOST = 'https://github.com';

interface DefaultChangelogNotesOptions {
  commitPartial?: string;
  headerPartial?: string;
  mainTemplate?: string;
}

interface Note {
  title: string;
  text: string;
}

export class DefaultChangelogNotes implements ChangelogNotes {
  // allow for customized commit template.
  private commitPartial?: string;
  private headerPartial?: string;
  private mainTemplate?: string;

  constructor(options: DefaultChangelogNotesOptions = {}) {
    this.commitPartial = options.commitPartial;
    this.headerPartial = options.headerPartial;
    this.mainTemplate = options.mainTemplate;
  }

  async buildNotes(
    commits: ConventionalCommit[],
    options: BuildNotesOptions
  ): Promise<string> {
    const context = {
      host: options.host || DEFAULT_HOST,
      owner: options.owner,
      repository: options.repository,
      version: options.version,
      previousTag: options.previousTag,
      currentTag: options.currentTag,
      linkCompare: !!options.previousTag,
    };

    const config: {[key: string]: ChangelogSection[]} = {};
    if (options.changelogSections) {
      config.types = options.changelogSections;
    }
    const preset = await presetFactory(config);
    // Replace the default ", closes" keyword with ", refs" to prevent GitHub from
    // automatically closing referenced issues when the release PR is merged.
    preset.writerOpts.commitPartial =
      this.commitPartial ||
      preset.writerOpts.commitPartial?.replace(/,\s*closes/g, ', refs');
    preset.writerOpts.headerPartial =
      this.headerPartial || preset.writerOpts.headerPartial;
    preset.writerOpts.mainTemplate =
      this.mainTemplate || preset.writerOpts.mainTemplate;
    // The preset links every `#N` in a subject as an issue. When the commit's
    // pull request is known, link that number as a pull request instead.
    const transform = preset.writerOpts.transform;
    preset.writerOpts.transform = (
      commit: {subject?: string; pullRequestNumber?: number},
      writerContext: object
    ) => {
      const transformed = transform(commit, writerContext);
      if (transformed?.subject && commit.pullRequestNumber !== undefined) {
        transformed.subject = linkPullRequest(
          transformed.subject,
          commit.pullRequestNumber,
          context.host,
          context.owner,
          context.repository
        );
      }
      return transformed;
    };
    const changelogCommits = commits.map(commit => {
      const notes = commit.notes
        .filter(note => note.title === 'BREAKING CHANGE')
        .map(note =>
          replaceIssueLink(
            note,
            context.host,
            context.owner,
            context.repository,
            commit.pullRequest?.number
          )
        );
      let subject = htmlEscape(commit.bareMessage);
      // Append author info if enabled and author is available
      if (options.includeCommitAuthors && commit.author) {
        const authorDisplay = commit.author.username
          ? `@${commit.author.username}`
          : commit.author.name;
        subject = `${subject} (${authorDisplay})`;
      }
      return {
        body: '', // commit.body,
        subject,
        type: commit.type,
        scope: commit.scope,
        notes,
        references: commit.references,
        mentions: [],
        merge: null,
        revert: null,
        header: commit.message,
        footer: commit.notes
          .filter(
            note =>
              note.title === 'RELEASE AS' && Version.isValidReleaseAs(note.text)
          )
          .map(note => `Release-As: ${note.text}`)
          .join('\n'),
        hash: commit.sha,
        pullRequestNumber: commit.pullRequest?.number,
      };
    });

    return conventionalChangelogWriter
      .parseArray(changelogCommits, context, preset.writerOpts)
      .trim();
  }
}

function replaceIssueLink(
  note: Note,
  host: string,
  owner: string,
  repo: string,
  pullRequestNumber?: number
): Note {
  note.text = note.text.replace(/\(#(\d+)\)/, (_match, number) => {
    const path = Number(number) === pullRequestNumber ? 'pull' : 'issues';
    return `([#${number}](${host}/${owner}/${repo}/${path}/${number}))`;
  });
  return note;
}

function linkPullRequest(
  subject: string,
  pullRequestNumber: number,
  host: string,
  owner: string,
  repo: string
): string {
  const issueLink = `[#${pullRequestNumber}](${host}/${owner}/${repo}/issues/${pullRequestNumber})`;
  const pullLink = `[#${pullRequestNumber}](${host}/${owner}/${repo}/pull/${pullRequestNumber})`;
  return subject.split(issueLink).join(pullLink);
}

function htmlEscape(message: string): string {
  return message.replace(/``[^`].*[^`]``|`[^`]*`|<|>/g, match =>
    match.length > 1 ? match : match === '<' ? '&lt;' : '&gt;'
  );
}
