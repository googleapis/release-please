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

import {readFileSync} from 'fs';
import {resolve} from 'path';
import * as snapshot from 'snap-shot-it';
import {describe, it} from 'mocha';
import {Version} from '../../src/version';
import {GenericJson} from '../../src/updaters/generic-json';
import {expect} from 'chai';

const fixturesPath = './test/updaters/fixtures';

describe('GenericJson', () => {
  describe('updateContent', () => {
    it('preserves response code order and number spelling outside the path', () => {
      const content = [
        '{',
        '  "info": {"version": "1.2.3"},',
        '  "responses": {"404": 0.0, "200": 1e2},',
        '  "~": {"info": {"version": "1.2.3"}}',
        '}',
        '',
      ].join('\r\n');
      const updater = new GenericJson('$.info.version', Version.parse('2.3.4'));
      expect(updater.updateContent(content)).to.equal(
        content.replace('1.2.3', '2.3.4')
      );
    });
    it('updates multiple strings in an array without reformatting it', () => {
      const content =
        '[{"a/b~c":"v1.2.3"},{"a/b~c":"v10.20.30"},{"x":"v1.2.3"}]';
      const updater = new GenericJson("$[*]['a/b~c']", Version.parse('2.3.4'));
      expect(updater.updateContent(content)).to.equal(
        '[{"a/b~c":"v2.3.4"},{"a/b~c":"v2.3.4"},{"x":"v1.2.3"}]'
      );
    });
    it('leaves an unmatched file byte-for-byte intact', () => {
      const content = '{"404": 0.0, "200": 1e2}';
      const updater = new GenericJson('$.version', Version.parse('2.3.4'));
      expect(updater.updateContent(content)).to.equal(content);
    });
    it('can update a version at the root of a JSON file', () => {
      const updater = new GenericJson('$', Version.parse('2.3.4'));
      expect(updater.updateContent('"1.2.3"\n')).to.equal('"2.3.4"\n');
    });

    it('updates matching entry', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './esy.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson('$.version', Version.parse('v2.3.4'));
      const newContent = updater.updateContent(oldContent);
      snapshot(newContent);
    });
    it('updates deep entry', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './package-lock-v2.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson(
        '$.packages..version',
        Version.parse('v2.3.4')
      );
      const newContent = updater.updateContent(oldContent);
      snapshot(newContent);
    });
    it('updates substring in matching entry', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './renovate-shared-preset.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson('$.extends.*', Version.parse('v2.3.4'));
      const newContent = updater.updateContent(oldContent);
      snapshot(newContent);
    });
    it('ignores non-matching entry', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './esy.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson('$.nonExistent', Version.parse('v2.3.4'));
      const newContent = updater.updateContent(oldContent);
      expect(newContent).to.eql(oldContent);
    });
    it('ignore array entry', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './renovate-shared-preset.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson('$.extends', Version.parse('v2.3.4'));
      const newContent = updater.updateContent(oldContent);
      expect(newContent).to.eql(oldContent);
    });
    it('ignore non-matching string', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './esy.json'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const updater = new GenericJson('$.author', Version.parse('v2.3.4'));
      const newContent = updater.updateContent(oldContent);
      expect(newContent).to.eql(oldContent);
    });
  });
});
