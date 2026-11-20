// Manager: scans a root folder (one subfolder per universe), parses
// each universe.json, validates, and serves Get/List. Read/ingest
// only — folders are the source of truth, this never writes.
package universe
