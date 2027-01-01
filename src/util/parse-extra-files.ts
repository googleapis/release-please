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

import {ExtraFile} from '../manifest';

function isExtraFile(value: unknown): value is ExtraFile {
  if (typeof value === 'string') return true;
  const file = value as {type?: unknown; path?: unknown} | null;
  return typeof file?.type === 'string' && typeof file.path === 'string';
}

/**
 * Parse the value of the `--extra-files` CLI option.
 *
 * @param {string} arg A comma separated list of paths, or a JSON array with the
 *   same items as the `extra-files` option in the manifest configuration.
 * @returns {ExtraFile[]} The extra files
 */
export function parseExtraFiles(arg: string): ExtraFile[] {
  let parsed: unknown;
  try {
    // `[1]` alone is a file name, not a JSON array
    if (/^\s*[[{]/.test(arg) && !/^\[\d+\]$/.test(arg)) {
      parsed = JSON.parse(arg);
    }
  } catch (err) {
    // broken JSON, as opposed to a path like `[slug]/page.tsx`
    if (/^\s*(\[\s*[{"']|\{\s*["'])/.test(arg)) {
      throw new Error(
        `--extra-files is not valid JSON: ${(err as Error).message}`
      );
    }
  }
  if (parsed === undefined) {
    return arg.split(',');
  }
  if (!Array.isArray(parsed) || !parsed.every(isExtraFile)) {
    throw new Error(
      '--extra-files must be a JSON array of paths and objects with a "type" and a "path"'
    );
  }
  return parsed;
}
