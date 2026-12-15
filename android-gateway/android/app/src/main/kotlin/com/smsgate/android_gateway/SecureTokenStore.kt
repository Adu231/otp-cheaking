package com.smsgate.android_gateway

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Android Keystore-backed storage for the gateway shared secret token.
 * Migrates any legacy plaintext token from FlutterSharedPreferences on first read
 * and deletes the legacy entry only after encrypted persistence succeeds.
 */
object SecureTokenStore {
    private const val TAG = "SecureTokenStore"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "smsgate_gateway_token_key_v1"
    private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_LENGTH_BITS = 128
    private const val CIPHER_VERSION_PREFIX = "v1:"

    private const val SECURE_PREFS_NAME = "smsgate_secure_prefs"
    private const val KEY_ENCRYPTED_TOKEN = "encrypted_gateway_token"

    private const val LEGACY_PREFS_NAME = "FlutterSharedPreferences"
    private const val LEGACY_KEY_DEVICE_TOKEN = "flutter.gateway_device_token"

    @Synchronized
    fun getToken(context: Context): String? {
        val securePrefs = context.getSharedPreferences(SECURE_PREFS_NAME, Context.MODE_PRIVATE)
        val encrypted = securePrefs.getString(KEY_ENCRYPTED_TOKEN, null)

        if (!encrypted.isNullOrEmpty()) {
            return decrypt(encrypted)
        }

        // One-time safe migration from legacy ordinary SharedPreferences
        val legacyPrefs = context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE)
        val legacyToken = legacyPrefs.getString(LEGACY_KEY_DEVICE_TOKEN, null)?.trim()
        if (!legacyToken.isNullOrEmpty()) {
            val migrated = saveToken(context, legacyToken)
            if (migrated) {
                legacyPrefs.edit().remove(LEGACY_KEY_DEVICE_TOKEN).commit()
                Log.i(TAG, "Migrated legacy gateway token to Android Keystore storage.")
                return legacyToken
            } else {
                Log.w(TAG, "Failed to migrate legacy gateway token to Keystore; preserving legacy entry.")
                return null
            }
        }

        return null
    }

    @Synchronized
    fun saveToken(context: Context, rawToken: String): Boolean {
        val token = rawToken.trim()
        if (token.isEmpty()) {
            clearToken(context)
            return true
        }

        val encrypted = encrypt(token) ?: return false
        val securePrefs = context.getSharedPreferences(SECURE_PREFS_NAME, Context.MODE_PRIVATE)
        val committed = securePrefs.edit().putString(KEY_ENCRYPTED_TOKEN, encrypted).commit()
        if (committed) {
            // Ensure no plaintext copy remains in legacy SharedPreferences
            val legacyPrefs = context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE)
            if (legacyPrefs.contains(LEGACY_KEY_DEVICE_TOKEN)) {
                legacyPrefs.edit().remove(LEGACY_KEY_DEVICE_TOKEN).commit()
            }
        }
        return committed
    }

    @Synchronized
    fun clearToken(context: Context) {
        val securePrefs = context.getSharedPreferences(SECURE_PREFS_NAME, Context.MODE_PRIVATE)
        securePrefs.edit().remove(KEY_ENCRYPTED_TOKEN).commit()

        val legacyPrefs = context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE)
        if (legacyPrefs.contains(LEGACY_KEY_DEVICE_TOKEN)) {
            legacyPrefs.edit().remove(LEGACY_KEY_DEVICE_TOKEN).commit()
        }
    }

    private fun getOrCreateSecretKey(): SecretKey? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            Log.e(TAG, "Android Keystore AES-GCM requires Android 6.0 (API 23) or higher.")
            return null
        }

        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val existingKey = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
            if (existingKey != null) {
                return existingKey
            }

            val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            val spec = KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            keyGenerator.init(spec)
            keyGenerator.generateKey()
        } catch (e: Exception) {
            Log.e(TAG, "Keystore key access/generation failed: ${e.javaClass.simpleName}")
            null
        }
    }

    private fun encrypt(plaintext: String): String? {
        val key = getOrCreateSecretKey() ?: return null
        return try {
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
            val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
            val cipherB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
            "$CIPHER_VERSION_PREFIX$ivB64:$cipherB64"
        } catch (e: Exception) {
            Log.e(TAG, "Token encryption failed: ${e.javaClass.simpleName}")
            null
        }
    }

    private fun decrypt(payload: String): String? {
        if (!payload.startsWith(CIPHER_VERSION_PREFIX)) {
            Log.e(TAG, "Unsupported encrypted token format.")
            return null
        }
        val key = getOrCreateSecretKey() ?: return null
        return try {
            val parts = payload.removePrefix(CIPHER_VERSION_PREFIX).split(":")
            if (parts.size != 2) return null
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val ciphertext = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        } catch (e: Exception) {
            Log.e(TAG, "Token decryption failed: ${e.javaClass.simpleName}")
            null
        }
    }
}
