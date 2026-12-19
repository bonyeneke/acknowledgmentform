function encodeBase64(bytes) {
  // A multiple of three keeps the concatenated Base64 chunks free of internal padding.
  const blockSize = 24 * 1024;
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + blockSize))));
  }
  return parts.join('');
}

export async function createMigrationBackup({organizations, selected, builtInDocuments}, readFile) {
  const snapshot = structuredClone({
    format: 'staff-acknowledgments-browser-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    selected,
    organizations,
    builtInDocuments
  });
  const missingFiles = [];
  const parts = [JSON.stringify(snapshot).slice(0, -1), ',"attachments":['];
  let attachmentCount = 0;
  for (const organization of snapshot.organizations) {
    for (const document of organization.docs) {
      if (document.kind === 'statement' || Object.hasOwn(snapshot.builtInDocuments, document.id)) continue;
      let file;
      try { file = await readFile(document.id, organization.id); } catch { /* Record missing or inaccessible files in the backup. */ }
      if (!file) {
        missingFiles.push({organizationId: organization.id, documentId: document.id, title: document.title, version: document.version});
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (attachmentCount) parts.push(',');
      parts.push(JSON.stringify({
        organizationId: organization.id,
        documentId: document.id,
        filename: document.filename || file.name || 'document.pdf',
        contentType: file.type || 'application/octet-stream',
        size: bytes.length,
        sha256,
        base64: encodeBase64(bytes)
      }));
      attachmentCount += 1;
    }
  }
  parts.push('],"missingFiles":', JSON.stringify(missingFiles), '}');
  return {blob: new Blob(parts, {type: 'application/json'}), attachmentCount, missingFiles};
}
