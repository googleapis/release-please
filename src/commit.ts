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

// eslint-disable-next-line @typescript-eslint/no-var-requires
const visit = require('unist-util-visit');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const visitWithAncestors = require('unist-util-visit-parents');
const NUMBER_REGEX = /^[0-9]+$/;
import {PullRequest} from './pull-request';
import {logger as defaultLogger, Logger} from './util/logger';

import * as parser from '@conventional-commits/parser';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const conventionalCommitsFilter = require('conventional-commits-filter');

export interface CommitAuthor {
  name: string;
  email?: string;
  username?: string;
}

export interface Commit {
  sha: string;
  message: string;
  files?: string[];
  pullRequest?: PullRequest;
  author?: CommitAuthor;
}

export interface ConventionalCommit extends Commit {
  type: string;
  scope: string | null;
  notes: parser.Note[];
  references: parser.Reference[];
  bareMessage: string;
  breaking: boolean;
}

type SummaryNodes =
  | parser.Type
  | parser.Scope
  | parser.BreakingChange
  | parser.Text;
type FooterNodes =
  | parser.Type
  | parser.Scope
  | parser.BreakingChange
  | parser.Separator
  | parser.Text
  | parser.Newline;

function getBlankConventionalCommit(): parser.ConventionalChangelogCommit {
  return {
    body: '',
    subject: '',
    type: '',
    scope: null,
    notes: [],
    references: [],
    mentions: [],
    merge: null,
    revert: null,
    header: '',
    footer: null,
  };
}
// Converts conventional commit AST into conventional-changelog's
// output format, see: https://www.npmjs.com/package/conventional-commits-parser
function toConventionalChangelogFormat(
  ast: parser.Message
): parser.ConventionalChangelogCommit[] {
  const commits: parser.ConventionalChangelogCommit[] = [];
  const headerCommit = getBlankConventionalCommit();
  // Separate the body and summary nodes, this simplifies the subsequent
  // tree walking logic:
  let body;
  let summary;
  visit(ast, ['body', 'summary'], (node: parser.Node) => {
    switch (node.type) {
      case 'body':
        body = node;
        break;
      case 'summary':
        summary = node;
        break;
    }
  });

  // <type>, "(", <scope>, ")", ["!"], ":", <whitespace>*, <text>
  visit(summary, (node: SummaryNodes) => {
    switch (node.type) {
      case 'type':
        headerCommit.type = node.value;
        headerCommit.header += node.value;
        break;
      case 'scope':
        headerCommit.scope = node.value;
        headerCommit.header += `(${node.value})`;
        break;
      case 'breaking-change':
        headerCommit.header += '!';
        break;
      case 'text':
        headerCommit.subject = node.value;
        headerCommit.header += `: ${node.value}`;
        break;
      default:
        break;
    }
  });

  // [<any body-text except pre-footer>]
  if (body) {
    visit(body, ['text', 'newline'], (node: parser.Text) => {
      headerCommit.body += node.value;
    });
  }

  // Extract BREAKING CHANGE notes, regardless of whether they fall in
  // summary, body, or footer:
  const breaking: parser.Note = {
    title: 'BREAKING CHANGE',
    text: '', // "text" will be populated if a BREAKING CHANGE token is parsed.
  };
  visitWithAncestors(
    ast,
    ['breaking-change'],
    (node: parser.BreakingChange, ancestors: parser.Node[]) => {
      let hitBreakingMarker = false;
      let parent = ancestors.pop();
      if (!parent) {
        return;
      }
      switch (parent.type) {
        case 'summary':
          breaking.text = headerCommit.subject;
          break;
        case 'body':
          breaking.text = '';
          // We treat text from the BREAKING CHANGE marker forward as
          // the breaking change notes:
          visit(
            parent,
            ['breaking-change', 'text', 'newline'],
            (node: SummaryNodes) => {
              if (node.type === 'breaking-change') {
                hitBreakingMarker = true;
                return;
              }
              if (!hitBreakingMarker) return;
              breaking.text += node.value;
            }
          );
          break;
        case 'token':
          // If the '!' breaking change marker is used, the breaking change
          // will be identified when the footer is parsed as a commit:
          if (!node.value.includes('BREAKING')) return;
          parent = ancestors.pop();
          visit(parent, ['text', 'newline'], (node: parser.Text) => {
            breaking.text = node.value;
          });
          break;
      }
    }
  );

  // Add additional breaking change detection from commit body
  if (body) {
    const bodyString = String(body);
    const breakingChangeMatch = bodyString.match(/BREAKING-CHANGE:\s*(.*)/);
    if (breakingChangeMatch && breakingChangeMatch[1]) {
      if (breaking.text) {
        breaking.text += '\n';
      }
      breaking.text += breakingChangeMatch[1].trim();
    }
  }

  if (breaking.text !== '') headerCommit.notes.push(breaking);

  // Populates references array from footers:
  // references: [{
  //    action: 'Closes',
  //    owner: null,
  //    repository: null,
  //    issue: '1', raw: '#1',
  //    prefix: '#'
  // }]
  visit(ast, ['footer'], (node: parser.Footer) => {
    const reference: parser.Reference = {
      prefix: '#',
      action: '',
      issue: '',
    };
    let hasRefSepartor = false;
    visit(
      node,
      ['type', 'separator', 'text'],
      (node: parser.Type | parser.Separator | parser.Text) => {
        switch (node.type) {
          case 'type':
            // refs, closes, etc:
            // TODO(@bcoe): conventional-changelog does not currently use
            // "reference.action" in its templates:
            reference.action = node.value;
            break;
          case 'separator':
            // Footer of the form "Refs #99":
            if (node.value.includes('#')) hasRefSepartor = true;
            break;
          case 'text':
            // Footer of the form "Refs: #99"
            if (node.value.charAt(0) === '#') {
              hasRefSepartor = true;
              reference.issue = node.value.substring(1);
              // TODO(@bcoe): what about references like "Refs: #99, #102"?
            } else {
              reference.issue = node.value;
            }
            break;
        }
      }
    );
    // TODO(@bcoe): how should references like "Refs: v8:8940" work.
    if (hasRefSepartor && reference.issue.match(NUMBER_REGEX)) {
      headerCommit.references.push(reference);
    }
  });

  /*
   * Split footers that resemble commits into additional commits, e.g.,
   * chore: multiple commits
   * chore(recaptchaenterprise): migrate recaptchaenterprise to the Java microgenerator
   *   Committer: @miraleung
   *   PiperOrigin-RevId: 345559154
   * ...
   */
  visitWithAncestors(
    ast,
    ['type'],
    (node: parser.Type, ancestors: parser.Node[]) => {
      let parent = ancestors.pop();
      if (!parent) {
        return;
      }
      if (parent.type === 'token') {
        parent = ancestors.pop();
        let footerText = '';
        const semanticFooter = node.value.toLowerCase() === 'release-as';
        visit(
          parent,
          ['type', 'scope', 'breaking-change', 'separator', 'text', 'newline'],
          (node: FooterNodes) => {
            switch (node.type) {
              case 'scope':
                footerText += `(${node.value})`;
                break;
              case 'separator':
                // Footers of the form Fixes #99, should not be parsed.
                if (node.value.includes('#')) return;
                footerText += `${node.value} `;
                break;
              default:
                footerText += node.value;
                break;
            }
          }
        );
        // Any footers that carry semantic meaning, e.g., Release-As, should
        // be added to the footer field, for the benefits of post-processing:
        if (semanticFooter) {
          let releaseAs = '';
          visit(parent, ['text'], (node: parser.Text) => {
            releaseAs = node.value;
          });
          // record Release-As footer as a note
          headerCommit.notes.push({
            title: 'RELEASE AS',
            text: releaseAs,
          });
          if (!headerCommit.footer) headerCommit.footer = '';
          headerCommit.footer += `\n${footerText.toLowerCase()}`.trimStart();
        }
        try {
          for (const commit of toConventionalChangelogFormat(
            parser.parser(footerText)
          )) {
            commits.push(commit);
          }
        } catch (err) {
          // Footer does not appear to be an additional commit.
        }
      }
    }
  );
  commits.push(headerCommit);
  return commits;
}

// TODO(@bcoe): now that we walk the actual AST of conventional commits
// we should be able to move post processing into
// to-conventional-changelog.ts.
function postProcessCommits(commit: parser.ConventionalChangelogCommit) {
  commit.notes.forEach(note => {
    let text = '';
    let i = 0;
    let extendedContext = false;
    for (const chunk of note.text.split(/\r?\n/)) {
      if (i > 0 && hasExtendedContext(chunk) && !extendedContext) {
        text = `${text.trim()}\n`;
        extendedContext = true;
      }
      if (chunk === '') break;
      else if (extendedContext) {
        text += `    ${chunk}\n`;
      } else {
        text += `${chunk} `;
      }
      i++;
    }
    note.text = text.trim();
  });

  const breakingChangeMatch = commit.body?.match(/BREAKING-CHANGE:\s*(.*)/);
  if (breakingChangeMatch && breakingChangeMatch[1]) {
    const existingNote = commit.notes.find(
      note => note.title === 'BREAKING CHANGE'
    );
    if (existingNote) {
      existingNote.text += `\n${breakingChangeMatch[1].trim()}`;
    } else {
      commit.notes.push({
        title: 'BREAKING CHANGE',
        text: breakingChangeMatch[1].trim(),
      });
    }
  }

  return commit;
}

// If someone wishes to include additional contextual information for a
// BREAKING CHANGE using markdown, they can do so by starting the line after the initial
// breaking change description with either:
//
// 1. a fourth-level header.
// 2. a bulleted list (using either '*' or '-').
//
// BREAKING CHANGE: there were breaking changes
// #### Deleted Endpoints
// - endpoint 1
// - endpoint 2
function hasExtendedContext(line: string) {
  if (line.match(/^#### |^[*-] /)) return true;
  return false;
}

function parseCommits(
  commitMessage: string,
  headerPattern?: RegExp
): parser.ConventionalChangelogCommit[] {
  const message = headerPattern
    ? toConventionalMessage(commitMessage, headerPattern)
    : commitMessage;
  let ast: parser.Message;
  try {
    ast = parser.parser(message);
  } catch (err) {
    const sanitizedMessage = sanitizeBodyScopes(message);
    if (sanitizedMessage === message) {
      throw err;
    }
    ast = parser.parser(sanitizedMessage);
  }
  return conventionalCommitsFilter(toConventionalChangelogFormat(ast)).map(
    postProcessCommits
  );
}

const UNTERMINATED_SCOPE_LINE_REGEX = /^[^\s:!()]+\([^()\r\n]*(?:\(|\r?$)/;

/**
 * `@conventional-commits/parser` attempts to parse the start of every body line
 * as a Conventional Commit footer (`<type>(<scope>): <value>`). If a body line
 * starts at column 0 with `token(` and encounters another `(` or end-of-line
 * before a closing `)` (such as nested parentheses `Foo.Bar(baz(abc))` or a
 * function call wrapped across lines), the parser's `scope()` rule throws an
 * uncaught `Error: unexpected token ... valid tokens [)]`.
 *
 * Since a valid Conventional Commit `<scope>` can never contain `(` or span
 * lines, prefixing a single space to matching body lines prevents `scope()`
 * from throwing while preserving all valid footers (`BREAKING CHANGE`,
 * `Release-As`, issue references, and footer commits).
 */
function sanitizeBodyScopes(message: string): string {
  const lines = message.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (UNTERMINATED_SCOPE_LINE_REGEX.test(lines[i])) {
      lines[i] = ` ${lines[i]}`;
    }
  }
  return lines.join('\n');
}

const REQUIRED_HEADER_PATTERN_GROUPS = ['type', 'subject'];

/**
 * Compiles the `commit-header-pattern` option: the source of a regular
 * expression that matches a commit header and captures the named groups
 * `type` and `subject`, and optionally `scope` and `breaking`.
 *
 * @param {string} pattern The regular expression source
 * @returns {RegExp} The pattern compiled with the `u` flag
 * @throws {Error} If the pattern is invalid or lacks a required group
 */
export function compileCommitHeaderPattern(pattern: string): RegExp {
  let headerPattern: RegExp;
  try {
    headerPattern = new RegExp(pattern, 'u');
  } catch (err) {
    throw new Error(
      `commit-header-pattern is not a valid regular expression: ${
        (err as Error).message
      }`
    );
  }
  const groupNames = namedGroupsOf(pattern);
  const missingGroups = REQUIRED_HEADER_PATTERN_GROUPS.filter(
    group => !groupNames.includes(group)
  );
  if (missingGroups.length > 0) {
    throw new Error(
      `commit-header-pattern ${pattern} is missing the named group(s) ${missingGroups
        .map(group => `(?<${group}>...)`)
        .join(', ')}`
    );
  }
  return headerPattern;
}

function namedGroupsOf(pattern: string): string[] {
  // The empty alternative always matches, and the match lists every named
  // group of the pattern, matched or not.
  const match = new RegExp(`(?:${pattern})|`, 'u').exec('');
  return Object.keys(match?.groups ?? {});
}

/**
 * Rebuilds a header matched by the `commit-header-pattern` option as the
 * Conventional Commits header `<type>(<scope>)!: <subject>`.
 *
 * @returns {string | undefined} The rebuilt header, or undefined if the
 *   header does not match the pattern
 */
function toConventionalHeader(
  header: string,
  headerPattern: RegExp
): string | undefined {
  const groups = headerPattern.exec(header)?.groups;
  if (!groups?.type || !groups.subject) {
    return undefined;
  }
  const scope = groups.scope ? `(${groups.scope})` : '';
  const breaking = groups.breaking ? '!' : '';
  return `${groups.type}${scope}${breaking}: ${groups.subject}`;
}

function withoutCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Replaces the header of a message, its first line that is not blank, with
 * the Conventional Commits header if it matches the `commit-header-pattern`
 * option. The body and footers are not changed.
 */
function toConventionalMessage(message: string, headerPattern: RegExp): string {
  const lines = message.split('\n');
  const headerIndex = lines.findIndex(line => line.trim() !== '');
  if (headerIndex === -1) {
    return message;
  }
  const line = lines[headerIndex];
  const header = withoutCarriageReturn(line);
  const conventionalHeader = toConventionalHeader(header, headerPattern);
  if (conventionalHeader === undefined) {
    return message;
  }
  lines[headerIndex] = conventionalHeader + line.slice(header.length);
  return lines.join('\n');
}

/**
 * Splits a squashed message before every paragraph whose first line matches
 * the `commit-header-pattern` option, the same way a squashed message is
 * split before a Conventional Commits header.
 */
function splitBeforeMatchingHeaders(
  message: string,
  headerPattern: RegExp
): string[] {
  const lines = message.split('\n');
  const isMatchingHeaderAfterBlankLine = (index: number) =>
    index >= 2 &&
    withoutCarriageReturn(lines[index - 1]) === '' &&
    toConventionalHeader(withoutCarriageReturn(lines[index]), headerPattern) !==
      undefined;
  const headerIndexes = lines
    .map((_line, index) => index)
    .filter(isMatchingHeaderAfterBlankLine);
  const messageStarts = [0, ...headerIndexes];
  return messageStarts
    .map((start, i) => {
      const nextStart = messageStarts[i + 1];
      if (nextStart === undefined) {
        return lines.slice(start).join('\n');
      }
      const blankLineIndex = nextStart - 1;
      return withoutCarriageReturn(
        lines.slice(start, blankLineIndex).join('\n')
      );
    })
    .filter(Boolean);
}

/**
 * Splits a commit message into multiple messages based on conventional commit format and nested commit blocks.
 * This function is capable of:
 * 1. Separating conventional commits (feat, fix, docs, etc.) within the main message.
 * 2. Extracting nested commits enclosed in BEGIN_NESTED_COMMIT/END_NESTED_COMMIT blocks.
 * 3. Preserving the original message structure outside of nested commit blocks.
 * 4. Handling multiple nested commits and conventional commits in a single message.
 * 5. Separating commits whose header matches the `commit-header-pattern` option.
 *
 * @param message The input commit message string
 * @param headerPattern The compiled `commit-header-pattern` option, if set
 * @returns An array of individual commit messages
 */
function splitMessages(message: string, headerPattern?: RegExp): string[] {
  const parts = message.split('BEGIN_NESTED_COMMIT');
  const messages = [parts.shift()!];
  for (const part of parts) {
    const [newMessage, ...rest] = part.split('END_NESTED_COMMIT');
    messages.push(newMessage);
    messages[0] = messages[0] + rest.join('END_NESTED_COMMIT');
  }

  const conventionalCommits = messages[0]
    .split(
      /\r?\n\r?\n(?=(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\(.*?\))?: )/
    )
    .filter(Boolean);
  const squashedCommits = headerPattern
    ? conventionalCommits.flatMap(commitMessage =>
        splitBeforeMatchingHeaders(commitMessage, headerPattern)
      )
    : conventionalCommits;
  return [...squashedCommits, ...messages.slice(1)];
}

/**
 * Given a list of raw commits, parse and expand into conventional commits.
 *
 * @param commits {Commit[]} The input commits
 * @param logger {Logger} Optional. Logs the commits that cannot be parsed
 * @param headerPattern {RegExp} Optional. The compiled `commit-header-pattern`
 *   option: a header that matches it is parsed as the Conventional Commits
 *   header built from its named groups
 *
 * @returns {ConventionalCommit[]} Parsed and expanded commits. There may be
 *   more commits returned as a single raw commit may contain multiple release
 *   messages.
 */
export function parseConventionalCommits(
  commits: Commit[],
  logger: Logger = defaultLogger,
  headerPattern?: RegExp
): ConventionalCommit[] {
  const conventionalCommits: ConventionalCommit[] = [];

  for (const commit of commits) {
    for (const commitMessage of splitMessages(
      preprocessCommitMessage(commit),
      headerPattern
    )) {
      try {
        for (const parsedCommit of parseCommits(commitMessage, headerPattern)) {
          const breaking =
            parsedCommit.notes.filter(note => note.title === 'BREAKING CHANGE')
              .length > 0;
          conventionalCommits.push({
            sha: commit.sha,
            message: parsedCommit.header,
            files: commit.files,
            pullRequest: commit.pullRequest,
            type: parsedCommit.type,
            scope: parsedCommit.scope,
            bareMessage: parsedCommit.subject,
            notes: parsedCommit.notes,
            references: parsedCommit.references,
            breaking,
            author: commit.author,
          });
        }
      } catch (_err) {
        logger.debug(
          `commit could not be parsed: ${commit.sha} ${
            commit.message.split('\n')[0]
          }`
        );
        logger.debug(`error message: ${_err}`);
      }
    }
  }

  return conventionalCommits;
}

const PULL_REQUEST_OVERRIDES = [
  {begin: 'BEGIN_COMMIT_OVERRIDE', end: 'END_COMMIT_OVERRIDE'},
  {begin: 'BEGIN_VERSION_OVERRIDE', end: 'END_VERSION_OVERRIDE'},
];

/**
 * Returns the commit with any override sections removed from its pull
 * request body, so that the commit message and versions can only come from
 * the commit itself.
 *
 * @param {Commit} commit The input commit
 * @returns {Commit} The same commit if it has no override sections, otherwise
 *   a copy without them.
 */
export function removePullRequestOverrides(commit: Commit): Commit {
  if (!commit.pullRequest) {
    return commit;
  }
  let body = commit.pullRequest.body;
  let previous: string;
  // Removing a section can join the text around it into a new begin marker,
  // so repeat until a pass changes nothing. No begin marker is left then.
  do {
    previous = body;
    for (const {begin, end} of PULL_REQUEST_OVERRIDES) {
      const [head, ...sections] = body.split(begin);
      // Keep only the text after the end marker of each section. A section
      // without an end marker runs to the end of the body.
      body =
        head +
        sections.map(section => section.split(end).slice(1).join(end)).join('');
    }
  } while (body !== previous);
  if (body === commit.pullRequest.body) {
    return commit;
  }
  return {...commit, pullRequest: {...commit.pullRequest, body}};
}

function preprocessCommitMessage(commit: Commit): string {
  // look for 'BEGIN_COMMIT_OVERRIDE' section of pull request body
  if (commit.pullRequest) {
    const overrideMessage = (
      commit.pullRequest.body.split('BEGIN_COMMIT_OVERRIDE')[1] || ''
    )
      .split('END_COMMIT_OVERRIDE')[0]
      .trim();
    if (overrideMessage) {
      return overrideMessage;
    }
  }
  return commit.message;
}
