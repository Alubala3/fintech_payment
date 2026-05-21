/**
 * Database Configuration Wrapper
 * 
 * Exports database operations using Supabase client
 */

const { supabase, initializeDatabase, testConnection } = require('./supabase');
const { logger } = require('../utils/logger');

/**
 * Connect to database
 */
const connectDatabase = async () => {
  try {
    await testConnection();
    logger.info('✅ Database connection established');
  } catch (error) {
    logger.error('Failed to connect to database', error);
    throw error;
  }
};

/**
 * Insert a record
 * 
 * @param {string} table - Table name
 * @param {Object} data - Data to insert
 * @returns {Promise<Object>} Inserted record
 */
const insert = async (table, data) => {
  const { data: result, error } = await supabase
    .from(table)
    .insert([data])
    .select();

  if (error) {
    throw new Error(`Insert error: ${error.message}`);
  }

  return result[0];
};

/**
 * Update a record
 * 
 * @param {string} table - Table name
 * @param {string} id - Record ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object>} Updated record
 */
const update = async (table, id, updates) => {
  const { data: result, error } = await supabase
    .from(table)
    .update({
      ...updates,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select();

  if (error) {
    throw new Error(`Update error: ${error.message}`);
  }

  return result[0];
};

/**
 * Select records
 * 
 * @param {string} table - Table name
 * @param {Object} options - Query options
 * @returns {Promise<Array>} Records
 */
const select = async (table, options = {}) => {
  let query = supabase.from(table).select(options.select || '*');

  // Apply filters
  if (options.where) {
    Object.entries(options.where).forEach(([key, value]) => {
      query = query.eq(key, value);
    });
  }

  // Apply ordering
  if (options.order) {
    query = query.order(options.order.by, { ascending: options.order.ascending !== false });
  }

  // Apply limit and offset
  if (options.limit) {
    query = query.limit(options.limit);
  }
  if (options.offset) {
    query = query.range(options.offset, options.offset + (options.limit || 10) - 1);
  }

  const { data, error } = await query;

  if (error) {
    throw new Error(`Select error: ${error.message}`);
  }

  return data || [];
};

/**
 * Get a single record by ID
 * 
 * @param {string} table - Table name
 * @param {string} id - Record ID
 * @returns {Promise<Object|null>} Record or null
 */
const getById = async (table, id) => {
  const { data, error } = await supabase
    .from(table)
    .select('*')
    .eq('id', id)
    .single();

  if (error && error.code !== 'PGRST116') { // PGRST116 = not found
    throw new Error(`Get error: ${error.message}`);
  }

  return data || null;
};

/**
 * Delete a record
 * 
 * @param {string} table - Table name
 * @param {string} id - Record ID
 * @returns {Promise<void>}
 */
const deleteRecord = async (table, id) => {
  const { error } = await supabase
    .from(table)
    .delete()
    .eq('id', id);

  if (error) {
    throw new Error(`Delete error: ${error.message}`);
  }
};

module.exports = {
  supabase,
  connectDatabase,
  insert,
  update,
  select,
  getById,
  deleteRecord,
  initializeDatabase,
};