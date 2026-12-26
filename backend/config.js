// System parameters (page 1). Change values here only.
module.exports = {
  QUOTA_BYTES: 15 * 1024 * 1024,
  SHARE_MINUTES: 10,
  VERSIONS_KEPT: 3,
  TYPES: { // extension: [mime, first bytes in hex]
    pdf: ['application/pdf', '25504446'],
    png: ['image/png', '89504e47'],
    jpg: ['image/jpeg', 'ffd8ff'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '504b0304'],
  },
};
