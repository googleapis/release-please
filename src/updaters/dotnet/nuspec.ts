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

import * as xpath from 'xpath';
import {Version} from '../../version';
import {BaseXml} from '../base-xml';

const XPATH_NUSPEC_METADATA =
  '/*[local-name()="package"]/*[local-name()="metadata"]';
const XPATH_NUSPEC_VERSION =
  '/*[local-name()="package"]/*[local-name()="metadata"]/*[local-name()="version"]';
const XPATH_NUSPEC_RELEASE_NOTES =
  '/*[local-name()="package"]/*[local-name()="metadata"]/*[local-name()="releaseNotes"]';

export interface NuspecOptions {
  version: Version;
  releaseNotes?: string;
}

/**
 * Updates version and releaseNotes in .nuspec files.
 */
export class Nuspec extends BaseXml {
  private readonly version: Version;
  private readonly releaseNotes?: string;

  constructor(options: NuspecOptions) {
    super();
    this.version = options.version;
    this.releaseNotes = options.releaseNotes;
  }

  protected updateDocument(document: Document): boolean {
    let updated = false;

    const version = this.version.toString();
    for (const node of xpath.select(XPATH_NUSPEC_VERSION, document) as Node[]) {
      if (node.textContent !== version) {
        node.textContent = version;
        updated = true;
      }
    }

    if (this.releaseNotes && this.releaseNotes.trim()) {
      const releaseNotesNodes = xpath.select(
        XPATH_NUSPEC_RELEASE_NOTES,
        document
      ) as Node[];

      if (releaseNotesNodes.length > 0) {
        for (const node of releaseNotesNodes) {
          if (node.textContent !== this.releaseNotes) {
            node.textContent = this.releaseNotes;
            updated = true;
          }
        }
      } else {
        const metadataNodes = xpath.select(
          XPATH_NUSPEC_METADATA,
          document
        ) as Element[];
        for (const metadataNode of metadataNodes) {
          const releaseNotesElement = metadataNode.namespaceURI
            ? document.createElementNS(
                metadataNode.namespaceURI,
                'releaseNotes'
              )
            : document.createElement('releaseNotes');
          releaseNotesElement.textContent = this.releaseNotes;
          appendChildWithIndentation(
            document,
            metadataNode,
            releaseNotesElement
          );
          updated = true;
        }
      }
    }

    return updated;
  }
}

function appendChildWithIndentation(
  document: Document,
  parent: Element,
  child: Element
) {
  const lastChild = parent.lastChild;
  if (
    lastChild &&
    lastChild.nodeType === 3 &&
    /^\s*\r?\n\s*$/.test(lastChild.nodeValue || '')
  ) {
    const childIndent = detectChildIndent(parent);
    const newline = (lastChild.nodeValue || '').includes('\r\n')
      ? '\r\n'
      : '\n';
    parent.insertBefore(
      document.createTextNode(`${newline}${childIndent}`),
      lastChild
    );
    parent.insertBefore(child, lastChild);
  } else {
    parent.appendChild(child);
  }
}

function detectChildIndent(parent: Element): string {
  for (let i = 0; i < parent.childNodes.length; i++) {
    const node = parent.childNodes.item(i);
    if (node.nodeType === 1 && node.previousSibling?.nodeType === 3) {
      const match = (node.previousSibling.nodeValue || '').match(
        /(?:^|\r?\n)([ \t]+)$/
      );
      if (match) {
        return match[1];
      }
    }
  }
  return '  ';
}
