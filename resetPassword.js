// Usage: node resetPassword.js <email> <newPassword>
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();
const User = require('./models/User');

async function reset() {
  const email = process.argv[2];
  const newPassword = process.argv[3];
  if (!email || !newPassword) {
    console.error('Usage: node resetPassword.js <email> <newPassword>');
    process.exit(1);
  }
  if (newPassword.length < 8) {
    console.error('Password must be at least 8 characters');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const user = await User.findOne({ email });
    if (!user) {
      console.error('User not found');
      process.exitCode = 1;
      return;
    }
    user.password = newPassword;
    await user.save();
    console.log('Password updated for', email);
  } finally {
    await mongoose.disconnect();
  }
}
reset().catch((err) => { console.error(err); process.exit(1); });
