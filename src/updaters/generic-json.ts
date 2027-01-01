// Copyright 2022 Google LLC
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

import {Updater} from '../update';
import {Version} from '../version';
import {visit} from 'jsonc-parser';
import {JSONPath} from 'jsonpath-plus';
import {logger as defaultLogger, Logger} from '../util/logger';

const VERSION_REGEX =
  /(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(-(?<preRelease>[\w.]+))?(\+(?<build>[-\w.]+))?/;

export class GenericJson implements Updater {
  readonly jsonpath: string;
  readonly version: Version;

  constructor(jsonpath: string, version: Version) {
    this.jsonpath = jsonpath;
    this.version = version;
  }
  /**
   * Given initial file contents, return updated contents.
   * @param {string} content The initial content
   * @returns {string} The updated content
   */
  updateContent(content: string, logger: Logger = defaultLogger): string {
    const data = JSON.parse(content);
    // Match by parent and key. JSONPath expressions can select the same string
    // in different objects, and not all JSON keys round-trip through JSONPath.
    const replacements = new Map<object | null, Map<string, string>>();
    JSONPath({
      resultType: 'all',
      path: this.jsonpath,
      json: data,
      callback: (payload, _payloadType, _fullPayload) => {
        if (typeof payload.value !== 'string') {
          logger.warn(`No string in ${this.jsonpath}. Skipping.`);
          return payload;
        }
        if (!payload.value.match(VERSION_REGEX)) {
          logger.warn(`No version found in ${this.jsonpath}. Skipping.`);
          return payload;
        }
        const fields = replacements.get(payload.parent) ?? new Map();
        fields.set(
          String(payload.parentProperty),
          JSON.stringify(
            payload.value.replace(VERSION_REGEX, this.version.toString())
          )
        );
        replacements.set(payload.parent, fields);
        return payload;
      },
    });
    if (!replacements.size) return content;

    // Edit only the selected string tokens. Re-serializing the whole document
    // sorts integer keys and changes the spelling of unrelated numbers.
    let result = '';
    let cursor = 0;
    visit(content, {
      onLiteralValue(value, offset, length, _line, _column, getPath) {
        if (typeof value !== 'string') return;
        const path = getPath();
        const key = path.pop() ?? null;
        const parent =
          key === null ? null : path.reduce((node, part) => node?.[part], data);
        const replacement = replacements.get(parent)?.get(String(key));
        if (replacement === undefined) return;
        result += content.slice(cursor, offset) + replacement;
        cursor = offset + length;
      },
    });
    return result + content.slice(cursor);
  }
}
