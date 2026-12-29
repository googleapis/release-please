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

import {describe, it} from 'mocha';
import {expect} from 'chai';
import {ReleasePleaseConfig} from '../../src/updaters/release-please-config';

describe('ReleasePleaseConfig', () => {
  describe('updateContent', () => {
    it('adds the package to an existing config without packages', async () => {
      const oldContent = JSON.stringify({'release-type': 'bazel'}, null, 2);
      const updater = new ReleasePleaseConfig('.', {releaseType: 'bazel'});
      const newContent = JSON.parse(updater.updateContent(oldContent));
      expect(newContent['release-type']).to.eql('bazel');
      expect(newContent.packages).to.eql({'.': {'release-type': 'bazel'}});
    });
    it('keeps the other packages of an existing config', async () => {
      const oldContent = JSON.stringify(
        {packages: {'pkg/a': {'release-type': 'node'}}},
        null,
        2
      );
      const updater = new ReleasePleaseConfig('pkg/b', {releaseType: 'go'});
      const newContent = JSON.parse(updater.updateContent(oldContent));
      expect(newContent.packages).to.eql({
        'pkg/a': {'release-type': 'node'},
        'pkg/b': {'release-type': 'go'},
      });
    });
  });
});
