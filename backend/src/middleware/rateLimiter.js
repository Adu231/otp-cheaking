const rateLimit = require('express-rate-limit');

/**
 * General API Rate Limiter
 * 100 requests per 15 minutes for web/auth/otp routes.
 * Gateway polling and server-to-server dispatch use dedicated limiters.
 */
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path.startsWith('/gateway') || req.path.startsWith('/dispatch'),
  message: {
    success: false,
    message: 'Too many requests from this IP, please try again after 15 minutes.'
  }
});

/**
 * Auth Rate Limiter (Register & Login)
 * 15 attempts per 15 minutes per IP
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please try again after 15 minutes.'
  }
});

/**
 * OTP Rate Limiter (Verify & Resend)
 * 10 requests per 10 minutes per IP
 */
const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many OTP requests. Please wait a few minutes before trying again.'
  }
});

/**
 * Android Gateway Polling & Status Rate Limiter
 * Supports 5-second polling (~180 req / 15 min) plus status callbacks with headroom
 */
const gatewayLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many gateway requests from this IP, please slow down polling.'
  }
});

/**
 * Server-to-Server Dispatch API Rate Limiter
 * Accommodates OTP bursts from DharRide backend while guarding against runaway loops
 */
const dispatchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many dispatch requests, please try again shortly.'
  }
});

module.exports = {
  apiLimiter,
  authLimiter,
  otpLimiter,
  gatewayLimiter,
  dispatchLimiter
};

