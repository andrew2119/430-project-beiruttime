CREATE INDEX identity_data_tombstones_operation
ON identity_data_tombstones (operation_id, source, object_id)
WHERE operation_id IS NOT NULL;
