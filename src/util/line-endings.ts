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

/**
 * Detects the line ending used by `content`: CRLF when the first
 * line terminator is `\r\n`, LF otherwise (including when the
 * content has no line terminator).
 *
 * @param content The file content to inspect.
 * @returns The detected line ending.
 */
export function detectLineEnding(content: string): '\r\n' | '\n' {
  const firstLineEnding = content.indexOf('\n');
  return firstLineEnding > 0 && content[firstLineEnding - 1] === '\r'
    ? '\r\n'
    : '\n';
}
