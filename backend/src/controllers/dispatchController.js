const crypto = require('crypto');
const SMSLog = require('../models/SMSLog');
const { sendError, normalizeIndianMobile, maskMobileNumber } = require('../utils/responseHandler');

const MAX_MESSAGE_LENGTH = 480;
const MAX_CLIENT_REF_LENGTH = 128;

const isDuplicateKeyError = (err) =>
  Boolean(err && (err.code === 11000 || (err.cause && err.cause.code === 11000)));

/**
 * Enqueue an SMS dispatch job for the In-House Android Gateway.
 * POST /api/dispatch/sms
 */
const enqueueSms = async (req, res) => {
  try {
    const { to, message, clientReferenceId } = req.body || {};

    // 1. Validate & normalize recipient phone number
    const mobileCheck = normalizeIndianMobile(to);
    if (!mobileCheck.isValid) {
      return sendError(res, mobileCheck.error, null, 400);
    }

    // 2. Validate message body (non-empty and bounded length)
    if (typeof message !== 'string' || message.trim().length === 0) {
      return sendError(res, 'Message text is required.', null, 400);
    }
    const cleanMessage = message.trim();
    if (cleanMessage.length > MAX_MESSAGE_LENGTH) {
      return sendError(
        res,
        `Message exceeds maximum allowed length of ${MAX_MESSAGE_LENGTH} characters.`,
        null,
        400
      );
    }

    // 3. Validate optional clientReferenceId for idempotency
    let cleanClientRefId = null;
    if (clientReferenceId !== undefined && clientReferenceId !== null) {
      if (typeof clientReferenceId !== 'string' || clientReferenceId.trim().length === 0) {
        return sendError(res, 'clientReferenceId must be a non-empty string when provided.', null, 400);
      }
      cleanClientRefId = clientReferenceId.trim();
      if (cleanClientRefId.length > MAX_CLIENT_REF_LENGTH) {
        return sendError(
          res,
          `clientReferenceId exceeds maximum length of ${MAX_CLIENT_REF_LENGTH} characters.`,
          null,
          400
        );
      }

      const existing = await SMSLog.findOne({ clientReferenceId: cleanClientRefId });
      if (existing) {
        return res.status(202).json({
          success: true,
          messageId: existing.providerMessageId,
          status: existing.messageStatus,
          deduplicated: true
        });
      }
    }

    // 4. Create Queued SMSLog job for AndroidGateway polling
    const messageId = `gw_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const logPayload = {
      mobileNumber: mobileCheck.normalized,
      provider: 'AndroidGateway',
      providerMessageId: messageId,
      message: cleanMessage,
      messageStatus: 'Queued'
    };
    if (cleanClientRefId) {
      logPayload.clientReferenceId = cleanClientRefId;
    }

    try {
      await SMSLog.create(logPayload);
    } catch (createError) {
      // Handle concurrent duplicate clientReferenceId race condition
      if (isDuplicateKeyError(createError) && cleanClientRefId) {
        const existing = await SMSLog.findOne({ clientReferenceId: cleanClientRefId });
        if (existing) {
          return res.status(202).json({
            success: true,
            messageId: existing.providerMessageId,
            status: existing.messageStatus,
            deduplicated: true
          });
        }
      }
      throw createError;
    }

    // Never log message body or OTP values
    console.log(
      `[Dispatch API] Queued SMS ${messageId} for ${maskMobileNumber(mobileCheck.normalized)}`
    );

    return res.status(202).json({
      success: true,
      messageId,
      status: 'Queued'
    });
  } catch (error) {
    console.error(`[Dispatch API Error] ${error.message}`);
    return sendError(res, 'Failed to queue SMS dispatch task.', null, 500);
  }
};

module.exports = {
  enqueueSms
};

