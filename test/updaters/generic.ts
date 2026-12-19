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

import {readFileSync} from 'fs';
import {resolve} from 'path';
import * as snapshot from 'snap-shot-it';
import {describe, it} from 'mocha';
import {expect} from 'chai';
import {Version} from '../../src/version';
import {Generic} from '../../src/updaters/generic';

const fixturesPath = './test/updaters/fixtures';

describe('Generic', () => {
  describe('updateContent', () => {
    it('updates generic version markers', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './Version.java'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const versions = new Map<string, Version>();
      const currentDate = new Date('2023-12-01T12:00:00Z');
      const pom = new Generic({
        versionsMap: versions,
        version: Version.parse('v2.3.4'),
        date: currentDate,
        dateFormat: '%d-%m-%Y',
      });
      const newContent = pom.updateContent(oldContent);
      snapshot(newContent);
    });

    it('updates every version on an annotated line', async () => {
      const oldContent =
        '![Version: 0.2.0](https://img.shields.io/badge/Version-0.2.0.svg) <!-- x-release-please-version -->\n' +
        '<!-- x-release-please-start-version -->\n' +
        'from 0.2.0 to 0.2.0\n' +
        '<!-- x-release-please-end -->';
      const updater = new Generic({
        version: Version.parse('0.3.0'),
      });
      const newContent = updater.updateContent(oldContent);
      expect(newContent).to.eql(
        '![Version: 0.3.0](https://img.shields.io/badge/Version-0.3.0.svg) <!-- x-release-please-version -->\n' +
          '<!-- x-release-please-start-version -->\n' +
          'from 0.3.0 to 0.3.0\n' +
          '<!-- x-release-please-end -->'
      );
    });
  });
});
