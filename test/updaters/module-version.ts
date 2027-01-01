// Copyright 2020 Google LLC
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
import {expect} from 'chai';
import * as snapshot from 'snap-shot-it';
import {describe, it} from 'mocha';
import {ModuleVersion} from '../../src/updaters/terraform/module-version';
import {Version} from '../../src/version';

const fixturesPath = './test/updaters/fixtures';

describe('versions.tf', () => {
  describe('updateContent', () => {
    it('updates version in versions.tf', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './versions.tf'),
        'utf8'
      ).replace(/\r\n/g, '\n');
      const version = new ModuleVersion({
        version: Version.parse('2.1.0'),
      });
      const newContent = version.updateContent(oldContent);
      snapshot(newContent);
    });
    it('updates dotted prerelease version in versions.tf', async () => {
      const oldContent = 'module_name = "foo/bar/baz/v1.2.4-beta.1"\n';
      const version = new ModuleVersion({
        version: Version.parse('1.2.4-beta.2'),
      });
      expect(version.updateContent(oldContent)).to.equal(
        'module_name = "foo/bar/baz/v1.2.4-beta.2"\n'
      );
    });
  });
});
