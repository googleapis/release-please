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

import {expect} from 'chai';
import {describe, it} from 'mocha';
import {parseExtraFiles} from '../../src/util/parse-extra-files';

describe('parseExtraFiles', () => {
  it('splits a comma separated list', () => {
    expect(parseExtraFiles('foo/bar.java,asdf/qwer.java')).to.eql([
      'foo/bar.java',
      'asdf/qwer.java',
    ]);
  });

  it('splits paths that start with a bracket or a brace', () => {
    expect(parseExtraFiles('[slug]/page.tsx,{app}.txt,[1].txt')).to.eql([
      '[slug]/page.tsx',
      '{app}.txt',
      '[1].txt',
    ]);
  });

  it('reads a number in brackets as a file name', () => {
    expect(parseExtraFiles('[1]')).to.eql(['[1]']);
  });

  it('reads a JSON array of paths and objects', () => {
    const extraFiles = [
      {type: 'yaml', path: 'values.yaml', jsonpath: '$.image.tag', glob: false},
      'foo/bar.java',
    ];
    expect(parseExtraFiles(JSON.stringify(extraFiles))).to.eql(extraFiles);
  });

  it('reads an empty JSON array', () => {
    expect(parseExtraFiles('[]')).to.eql([]);
  });

  for (const arg of [
    '[null]',
    '["foo/bar.java", null]',
    '[1, 2]',
    '[["foo/bar.java"]]',
    '[{}]',
    '[{"type": "json"}]',
    '[{"path": "package.json"}]',
    '{"type": "pom", "path": "pom.xml"}',
  ]) {
    it(`rejects ${arg}`, () => {
      expect(() => parseExtraFiles(arg)).to.throw(
        '--extra-files must be a JSON array'
      );
    });
  }

  for (const arg of [
    '[{"type": "json"',
    '["foo/bar.java",]',
    "['foo/bar.java']",
    '{"type": ',
  ]) {
    it(`rejects the broken JSON ${arg}`, () => {
      expect(() => parseExtraFiles(arg)).to.throw(
        '--extra-files is not valid JSON'
      );
    });
  }
});
