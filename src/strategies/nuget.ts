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

import {GitHubFileContents} from '@google-automations/git-file-utils';
import * as dom from '@xmldom/xmldom';
import * as xpath from 'xpath';
import {FileNotFoundError} from '../errors';
import {Update} from '../update';
import {Changelog} from '../updaters/changelog';
import {Nuspec} from '../updaters/dotnet/nuspec';
import {Generic} from '../updaters/generic';
import {BaseStrategy, BuildUpdatesOptions} from './base';

const XPATH_NUSPEC_ID =
  '/*[local-name()="package"]/*[local-name()="metadata"]/*[local-name()="id"]';

/**
 * Strategy for NuGet projects. It updates all found .nuspec files automatically.
 */
export class NuGet extends BaseStrategy {
  private nuspecFiles?: string[];
  private nuspecContents = new Map<string, GitHubFileContents>();

  private async getNuspecFiles(): Promise<string[]> {
    if (!this.nuspecFiles) {
      this.nuspecFiles = await this.github.findFilesByExtensionAndRef(
        'nuspec',
        this.targetBranch,
        this.path
      );
    }
    return this.nuspecFiles;
  }

  async getDefaultPackageName(): Promise<string | undefined> {
    const nuspecFiles = await this.getNuspecFiles();
    if (nuspecFiles.length === 0) {
      return undefined;
    }

    const nuspecPath = this.addPath(nuspecFiles[0]);
    try {
      let contents = this.nuspecContents.get(nuspecPath);
      if (!contents) {
        contents = await this.github.getFileContentsOnBranch(
          nuspecPath,
          this.targetBranch
        );
        this.nuspecContents.set(nuspecPath, contents);
      }
      const document = new dom.DOMParser().parseFromString(
        contents.parsedContent
      );
      const nodes = xpath.select(XPATH_NUSPEC_ID, document) as Node[];
      const id = nodes[0]?.textContent?.trim();
      return id || undefined;
    } catch (e) {
      if (e instanceof FileNotFoundError) {
        return undefined;
      }
      throw e;
    }
  }

  protected async buildUpdates(
    options: BuildUpdatesOptions
  ): Promise<Update[]> {
    const version = options.newVersion;
    const versionsMap = options.versionsMap;
    const updates: Update[] = [];

    // Update *.nuspec files
    const nuspecFiles = await this.getNuspecFiles();

    nuspecFiles.forEach(path => {
      const fullPath = this.addPath(path);
      const cachedFileContents = this.nuspecContents.get(fullPath);
      updates.push({
        path: fullPath,
        createIfMissing: false,
        cachedFileContents,
        updater: new Nuspec({
          version,
          releaseNotes: options.changelogEntry,
        }),
      });
      updates.push({
        path: fullPath,
        createIfMissing: false,
        cachedFileContents,
        updater: new Generic({version, versionsMap}),
      });
    });
    !this.skipChangelog &&
      updates.push({
        path: this.addPath(this.changelogPath),
        createIfMissing: true,
        updater: new Changelog({
          version,
          changelogEntry: options.changelogEntry,
        }),
      });

    return updates;
  }
}
