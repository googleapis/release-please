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

import {expect} from 'chai';
import {readFileSync} from 'fs';
import {resolve} from 'path';
import * as snapshot from 'snap-shot-it';
import {describe, it} from 'mocha';
import {AppJson} from '../../../src/updaters/expo/app-json';
import {Version} from '../../../src/version';

const fixturesPath = './test/updaters/fixtures';

describe('AppJson', () => {
  describe('updateContent', () => {
    const updater = new AppJson({
      version: Version.parse('3.2.1'),
      expoSDKVersion: Version.parse('44.0.0'),
    });

    it('updates the root config and keeps its shape and indentation', () => {
      const config = {
        name: 'Sample',
        version: '1.2.3',
        ios: {buildNumber: '1.2.3', supportsTablet: true},
        android: {versionCode: 440010203, package: 'org.example.demo'},
        extra: {version: '1.2.3'},
      };
      const content = JSON.stringify(config, null, 4) + '\n';
      expect(updater.updateContent(content)).to.equal(
        content
          .replace('"version": "1.2.3"', '"version": "3.2.1"')
          .replace('"buildNumber": "1.2.3"', '"buildNumber": "3.2.1"')
          .replace('440010203', '440030201')
      );
    });

    it('updates a root version without adding platform fields', () => {
      expect(updater.updateContent('{"version":"1.0.0"}')).to.equal(
        '{"version":"3.2.1"}'
      );
    });

    it('adds a missing root version without adding platform counters', () => {
      const content = '{"name":"Sample","ios":{},"android":{}}';
      expect(updater.updateContent(content)).to.equal(
        '{"name":"Sample","ios":{},"android":{},"version":"3.2.1"}'
      );
    });

    it('prefers the expo object when both forms are present', () => {
      const content = '{"version":"other","expo":{"version":"1.0.0"}}';
      expect(updater.updateContent(content)).to.equal(
        '{"version":"other","expo":{"version":"3.2.1"}}'
      );
    });

    it('updates the app versions', async () => {
      const oldContent = readFileSync(
        resolve(fixturesPath, './expo/app.json'),
        'utf8'
      );
      const newContent = updater.updateContent(oldContent);
      snapshot(newContent.replace(/\r\n/g, '\n'));
    });
  });
});
