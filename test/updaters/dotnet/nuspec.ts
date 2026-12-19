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
import {Nuspec} from '../../../src/updaters/dotnet/nuspec';
import {Version} from '../../../src/version';

const NUSPEC_WITH_XMLNS_NO_RELEASE_NOTES = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2010/07/nuspec.xsd">
  <metadata>
    <id>My.NuGet.Package</id>
    <version>1.2.3</version>
    <authors>Author</authors>
  </metadata>
</package>
`;

const NUSPEC_WITH_XMLNS_AND_RELEASE_NOTES = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2010/07/nuspec.xsd">
  <metadata>
    <id>My.NuGet.Package</id>
    <version>1.2.3</version>
    <releaseNotes>Old notes</releaseNotes>
  </metadata>
</package>
`;

const NUSPEC_WITHOUT_XMLNS = `<?xml version="1.0" encoding="utf-8"?>
<package>
  <metadata>
    <id>My.Plain.Package</id>
    <version>1.2.3</version>
    <releaseNotes>Old notes</releaseNotes>
  </metadata>
</package>
`;

describe('Nuspec', () => {
  describe('updateContent', () => {
    it('updates version and creates releaseNotes when missing in namespaced nuspec', () => {
      const updater = new Nuspec({
        version: Version.parse('2.0.0'),
        releaseNotes: '### Features\n\n* add support for <tag> & more',
      });

      const updated = updater.updateContent(NUSPEC_WITH_XMLNS_NO_RELEASE_NOTES);
      expect(updated).to.include('<version>2.0.0</version>');
      expect(updated).to.include(
        '    <releaseNotes>### Features\n\n* add support for &lt;tag&gt; &amp; more</releaseNotes>\n  </metadata>'
      );
      expect(updated).to.not.include('xmlns=""');
    });

    it('updates existing version and releaseNotes in namespaced nuspec', () => {
      const updater = new Nuspec({
        version: Version.parse('2.0.0'),
        releaseNotes: '## 2.0.0\n\n* fix bug',
      });

      const updated = updater.updateContent(
        NUSPEC_WITH_XMLNS_AND_RELEASE_NOTES
      );
      expect(updated).to.include('<version>2.0.0</version>');
      expect(updated).to.include(
        '<releaseNotes>## 2.0.0\n\n* fix bug</releaseNotes>'
      );
      expect(updated).to.not.include('Old notes');
    });

    it('updates version and releaseNotes in non-namespaced nuspec', () => {
      const updater = new Nuspec({
        version: Version.parse('2.0.0'),
        releaseNotes: '## 2.0.0\n\n* fix bug',
      });

      const updated = updater.updateContent(NUSPEC_WITHOUT_XMLNS);
      expect(updated).to.include('<version>2.0.0</version>');
      expect(updated).to.include(
        '<releaseNotes>## 2.0.0\n\n* fix bug</releaseNotes>'
      );
      expect(updated).to.not.include('Old notes');
    });

    it('does not modify releaseNotes when releaseNotes option is empty or omitted', () => {
      const updater = new Nuspec({
        version: Version.parse('2.0.0'),
      });

      const updated = updater.updateContent(NUSPEC_WITH_XMLNS_NO_RELEASE_NOTES);
      expect(updated).to.include('<version>2.0.0</version>');
      expect(updated).to.not.include('<releaseNotes>');
    });

    it('returns original content when nothing changed', () => {
      const updater = new Nuspec({
        version: Version.parse('1.2.3'),
        releaseNotes: 'Old notes',
      });

      const updated = updater.updateContent(
        NUSPEC_WITH_XMLNS_AND_RELEASE_NOTES
      );
      expect(updated).to.eql(NUSPEC_WITH_XMLNS_AND_RELEASE_NOTES);
    });
  });
});
