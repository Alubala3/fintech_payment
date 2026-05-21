/**
 * Run this ONCE to see your merchants table columns
 * node debug-schema.js
 * Place at: E:\fintech_payment\debug-schema.js
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY
);

async function run() {
  console.log('\n🔍 Checking merchants table structure...\n');

  // Fetch one row to see column names
  const { data, error } = await supabase
    .from('merchants')
    .select('*')
    .limit(1);

  if (error) {
    console.error('❌ Error:', error.message);
    return;
  }

  if (!data || data.length === 0) {
    console.log('⚠️  Table is empty — cannot detect columns from data.');
    console.log('   Try inserting a test row manually in Supabase dashboard.\n');
    return;
  }

  const columns = Object.keys(data[0]);
  console.log('✅ Columns found in merchants table:\n');
  columns.forEach(col => console.log(`   • ${col}`));

  console.log('\n📋 Checking for required columns:');
  const required = ['id','business_name','email','password_hash','api_key','status','kyc_status','session_token','session_expires_at'];
  const optional = ['phone','sandbox_api_key','api_key_hash'];

  required.forEach(col => {
    const exists = columns.includes(col);
    console.log(`   ${exists ? '✅' : '❌'} ${col} ${exists ? '' : '← MISSING — needs to be added'}`);
  });

  console.log('\n📋 Optional columns:');
  optional.forEach(col => {
    const exists = columns.includes(col);
    console.log(`   ${exists ? '✅' : '⚠️ '} ${col} ${exists ? '' : '← not present (optional)'}`);
  });

  console.log('\n');
}

run();