const path = require('node:path');
const mongoose = require('mongoose');
const User = require('../models/User.model');
const { ROLES } = require('../constants/rbac.constant');

const DEFAULT_ADMIN_EMAIL = 'admin@rentalhub.thanquocthinh.id.vn';

function getAdminEmail() {
  const configured = typeof process.env.ADMIN_SEED_EMAIL === 'string'
    ? process.env.ADMIN_SEED_EMAIL.trim().toLowerCase()
    : '';
  return configured || DEFAULT_ADMIN_EMAIL;
}

async function seedAdmin(password, { skipIfMissingPassword = false } = {}) {
  const adminEmail = getAdminEmail();
  const filter = { email: adminEmail };
  let existingUser = await User.findOne(filter).select('role').lean();

  if (!existingUser) {
    const normalizedPassword = typeof password === 'string' ? password.trim() : '';
    if (!normalizedPassword) {
      if (skipIfMissingPassword) {
        return { action: 'skipped', email: adminEmail };
      }
      throw new Error('Cần cung cấp ADMIN_SEED_PASSWORD để tạo tài khoản super_admin.');
    }

    await User.init();
    try {
      await User.create({
        fullName: 'RentalHub Super Admin',
        email: adminEmail,
        password: normalizedPassword,
        role: ROLES.SUPER_ADMIN
      });
      return { action: 'created', email: adminEmail };
    } catch (error) {
      if (error.code !== 11000 || !error.keyPattern?.email) throw error;
      existingUser = await User.findOne(filter).select('role').lean();
      if (!existingUser) throw error;
    }
  }

  if (existingUser.role === ROLES.ADMIN) {
    await User.updateOne(filter, { $set: { role: ROLES.SUPER_ADMIN } });
    return { action: 'upgraded', email: adminEmail };
  }

  if (existingUser.role !== ROLES.SUPER_ADMIN) {
    throw new Error(`Email ${adminEmail} đã thuộc về tài khoản có quyền khác.`);
  }

  return { action: 'exists', email: adminEmail };
}

async function main() {
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
  const { MONGO_URI, ADMIN_SEED_PASSWORD } = process.env;
  if (!MONGO_URI) throw new Error('Cần cung cấp MONGO_URI để kết nối MongoDB.');

  try {
    await mongoose.connect(MONGO_URI).catch(() => {
      throw new Error('Không thể kết nối MongoDB. Hãy kiểm tra cấu hình MONGO_URI.');
    });

    const result = await seedAdmin(ADMIN_SEED_PASSWORD);
    if (result.action === 'created') {
      console.log(`Đã tạo tài khoản super_admin ${result.email}.`);
    } else if (result.action === 'upgraded') {
      console.log(`Đã nâng cấp tài khoản ${result.email} lên super_admin.`);
    } else {
      console.log(`Tài khoản super_admin ${result.email} đã tồn tại.`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Lỗi seed admin: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { seedAdmin, getAdminEmail, DEFAULT_ADMIN_EMAIL };
