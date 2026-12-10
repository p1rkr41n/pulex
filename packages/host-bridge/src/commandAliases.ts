/**
 * Canonical Command Aliases between Tauri v2 Namespaces and Legacy Electron IPC
 */

export const COMMAND_ALIAS_MAP: Record<string, string> = {
  // Core Pulex / Legacy Toad Commands
  "toad:init_main": "initMain",
  "toad:get_config": "getToadConfig",
  "toad:new_window": "newWindowFromDSPath",
  "toad:get_startup_args": "getStartupArgs",
  "toad:browse_export_path": "browse-export-path",
  "toad:export_file": "export-file",
  "pulex:export_file": "export-file",
  "toad:export_cancel": "export_cancel",
  "pulex:export_cancel": "export_cancel",
  "toad:reveal_in_folder": "reveal_in_folder",
  "pulex:reveal_in_folder": "reveal_in_folder",
  "toad:save_workspace": "saveWorkspace",

  // Dialog, Clipboard & Shell Plugins
  "plugin:dialog|open": "dialog:showOpenDialog",
  "plugin:dialog|save": "dialog:showSaveDialog",
  "plugin:dialog|message": "errorDialog",
  "plugin:clipboard-manager|write_text": "clipboard:writeText",
  "plugin:opener|open_url": "shell:openExternal",

  // Project Workspace Commands
  "project:get_workspace": "project:getWorkspace",
  "project:add_files": "project:addFiles",
  "project:add_folder": "project:addFolder",
  "project:delete": "project:delete",
  "project:rename": "project:rename",
  "project:create": "project:create",
  "project:set_active": "project:setActive",
  "project:reconcile": "project:reconcile",
  "project:get_files": "project:getFiles",
  "project:delete_all": "project:deleteAll",
  "project:get_cache_size": "project:getCacheSize",
  "project:purge_cache": "project:purgeCache",
  "project:remove_file": "project:removeFile",
  "project:move_orphan_files": "project:moveOrphanFiles",

  // Engine, Derived Views & Query Commands (canonical toad:* names first so reverse map preserves them)
  "engine:get_status": "engine:status",
  "engine:do_restart": "engine:restart",
  "view:register_derived": "view:registerDerived",
  "view:get_derived": "view:getDerived",
  "toad:get_setup_info": "getSetupInfo",
  "toad:open_example": "openExample",
  "toad:eval_query": "DataSourceConnection.evalQuery",
  "toad:query": "DataSourceConnection.evalQuery",
  "evalQuery": "DataSourceConnection.evalQuery",
  "toad:row_count": "DataSourceConnection.rowCount",
  "rowCount": "DataSourceConnection.rowCount",
  "toad:get_table_schema": "DataSourceConnection.getTableSchema",
  "pulex:get_table_schema": "DataSourceConnection.getTableSchema",
  "toad:schema": "DataSourceConnection.getTableSchema",
  "schema": "DataSourceConnection.getTableSchema",
  "getTableSchema": "DataSourceConnection.getTableSchema",
  "toad:run_sql_arrow": "DataSourceConnection.runSqlQueryArrow",
  "toad:get_table_name": "DataSourceConnection.getTableName",
  "getTableName": "DataSourceConnection.getTableName",
  "toad:get_root_node": "DataSourceConnection.getRootNode",
  "getRootNode": "DataSourceConnection.getRootNode",
  "toad:get_children": "DataSourceConnection.getChildren",
  "getChildren": "DataSourceConnection.getChildren",
  "toad:get_column_stats_map": "DataSourceConnection.getColumnStatsMap",
  "getColumnStatsMap": "DataSourceConnection.getColumnStatsMap",
  "toad:run_sql": "DataSourceConnection.runSqlQuery",
  "runSqlQuery": "DataSourceConnection.runSqlQuery",
  "toad:get_data_sources": "getDataSources",
  "getDataSources": "getDataSources",

  // Forensics & Ingestion Commands
  "toad:ingest_file": "ingest_file",
  "pulex:ingest_file": "ingest_file",
  "toad:ingest_batch": "ingest_batch",
  "pulex:ingest_batch": "ingest_batch",
  "toad:ingest_cancel": "ingest_cancel",
  "pulex:ingest_cancel": "ingest_cancel",
  "toad:ingest_vip": "ingest_vip",
  "pulex:ingest_vip": "ingest_vip",
  "toad:ingest_pause": "ingest_pause",
  "pulex:ingest_pause": "ingest_pause",
  "toad:ingest_resume": "ingest_resume",
  "pulex:ingest_resume": "ingest_resume",
  "toad:get_ingest_queue": "get_ingest_queue",
  "pulex:get_ingest_queue": "get_ingest_queue",

  // Window Zoom & Application Lifecycle
  "toad:set_zoom": "setZoom",
  "toad:quit_app": "quitApp",
};

/**
 * Reverse mapping: Legacy IPC Channel -> Canonical Tauri Namespaced Name.
 * Preserves the first (canonical namespaced) registration when multiple aliases share a legacy target.
 */
export const REVERSE_COMMAND_ALIAS_MAP: Record<string, string> = Object.entries(
  COMMAND_ALIAS_MAP
).reduce((acc, [tauriCmd, legacyCmd]) => {
  if (!(legacyCmd in acc)) {
    acc[legacyCmd] = tauriCmd;
  }
  return acc;
}, {
  ingestFile: "toad:ingest_file",
  "pulex:ingest_file": "toad:ingest_file",
  ingestBatch: "toad:ingest_batch",
  "pulex:ingest_batch": "toad:ingest_batch",
  cancelIngest: "toad:ingest_cancel",
  ingestCancel: "toad:ingest_cancel",
  "pulex:ingest_cancel": "toad:ingest_cancel",
  prioritizeIngest: "toad:ingest_vip",
  ingestVip: "toad:ingest_vip",
  "pulex:ingest_vip": "toad:ingest_vip",
  ingestPause: "toad:ingest_pause",
  "pulex:ingest_pause": "toad:ingest_pause",
  ingestResume: "toad:ingest_resume",
  "pulex:ingest_resume": "toad:ingest_resume",
  getIngestQueue: "toad:get_ingest_queue",
  "pulex:get_ingest_queue": "toad:get_ingest_queue",
  evalQuery: "toad:eval_query",
  rowCount: "toad:row_count",
  getTableSchema: "toad:get_table_schema",
  getTableName: "toad:get_table_name",
  getRootNode: "toad:get_root_node",
  getChildren: "toad:get_children",
  getColumnStatsMap: "toad:get_column_stats_map",
  runSqlQuery: "toad:run_sql",
  runSqlQueryArrow: "toad:run_sql_arrow",
  exportFile: "toad:export_file",
  export_file: "toad:export_file",
  "pulex:export_file": "toad:export_file",
  exportCancel: "toad:export_cancel",
  "pulex:export_cancel": "toad:export_cancel",
  revealInFolder: "toad:reveal_in_folder",
  "pulex:reveal_in_folder": "toad:reveal_in_folder",
  "pulex:get_table_schema": "toad:get_table_schema",
  "pulex:set_zoom": "toad:set_zoom",
  set_zoom: "toad:set_zoom",
  "pulex:quit_app": "toad:quit_app",
  quit_app: "toad:quit_app",
} as Record<string, string>);
