package com.vidhub.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.view.KeyEvent;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media.app.NotificationCompat.MediaStyle;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Servicio nativo de notificación multimedia (barra de estado, pantalla bloqueada y Bluetooth)
 * para Solo Audio, Segundo Plano y Ventana Flotante PiP en Android.
 */
public class MediaControlService extends Service {
    private static final String CHANNEL_ID = "vidhub_media_channel";
    private static final int NOTIFICATION_ID = 4101;

    public static final String ACTION_UPDATE = "com.vidhub.app.MEDIA_UPDATE";
    public static final String ACTION_STOP = "com.vidhub.app.MEDIA_STOP";
    public static final String ACTION_PLAY = "com.vidhub.app.MEDIA_PLAY";
    public static final String ACTION_PAUSE = "com.vidhub.app.MEDIA_PAUSE";
    public static final String ACTION_NEXT = "com.vidhub.app.MEDIA_NEXT";
    public static final String ACTION_PREV = "com.vidhub.app.MEDIA_PREV";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ARTWORK = "artwork";
    public static final String EXTRA_PLAYING = "playing";
    public static final String EXTRA_DURATION_MS = "durationMs";
    public static final String EXTRA_POSITION_MS = "positionMs";
    public static final String EXTRA_HAS_NEXT = "hasNext";
    public static final String EXTRA_HAS_PREV = "hasPrev";

    public interface MediaActionBridge {
        void onMediaAction(String action, long seekMs);
    }

    private static volatile MediaActionBridge actionBridge = null;

    public static void setActionBridge(@Nullable MediaActionBridge bridge) {
        actionBridge = bridge;
    }

    private MediaSessionCompat mediaSession;
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private long lastHeadsetHookAtMs = 0L;
    private Runnable pendingSingleTapRunnable = null;
    private long lastNextTapAtMs = 0L;
    private Runnable pendingSingleNextRunnable = null;

    private String currentTitle = "VidHub";
    private String currentArtist = "VidHub Personal";
    private String currentArtworkUrl = "";
    private Bitmap currentArtwork = null;
    private boolean currentPlaying = false;
    private long currentDurationMs = 0L;
    private long currentPositionMs = 0L;
    private boolean currentHasNext = false;
    private boolean currentHasPrev = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        mediaSession = new MediaSessionCompat(this, "VidHubMediaSession");
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                dispatchAction("play", -1);
            }

            @Override
            public void onPause() {
                dispatchAction("pause", -1);
            }

            @Override
            public void onSkipToNext() {
                handleNextButtonTap();
            }

            @Override
            public void onSkipToPrevious() {
                dispatchAction("prev", -1);
            }

            @Override
            public void onSeekTo(long pos) {
                dispatchAction("seekto", pos);
            }

            @Override
            public boolean onMediaButtonEvent(Intent mediaButtonEvent) {
                if (mediaButtonEvent != null) {
                    KeyEvent keyEvent = mediaButtonEvent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                    if (keyEvent != null
                        && keyEvent.getAction() == KeyEvent.ACTION_DOWN
                        && keyEvent.getRepeatCount() == 0) {
                        int kc = keyEvent.getKeyCode();
                        if (kc == KeyEvent.KEYCODE_VOICE_ASSIST || kc == KeyEvent.KEYCODE_ASSIST) {
                            launchVoiceCaptureFromIntercom();
                            return true;
                        }
                        if (kc == KeyEvent.KEYCODE_MEDIA_NEXT) {
                            handleNextButtonTap();
                            return true;
                        }
                        if (kc == KeyEvent.KEYCODE_HEADSETHOOK
                            || kc == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                            || kc == KeyEvent.KEYCODE_MEDIA_PLAY
                            || kc == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                            long now = System.currentTimeMillis();
                            if (now - lastHeadsetHookAtMs <= 500L) {
                                // Doble toque rápido en el intercomunicador del casco -> abrir voz Bluetooth
                                lastHeadsetHookAtMs = 0L;
                                if (pendingSingleTapRunnable != null) {
                                    mainHandler.removeCallbacks(pendingSingleTapRunnable);
                                    pendingSingleTapRunnable = null;
                                }
                                launchVoiceCaptureFromIntercom();
                                return true;
                            } else {
                                lastHeadsetHookAtMs = now;
                                if (pendingSingleTapRunnable != null) {
                                    mainHandler.removeCallbacks(pendingSingleTapRunnable);
                                }
                                final boolean forcePlay = (kc == KeyEvent.KEYCODE_MEDIA_PLAY);
                                final boolean forcePause = (kc == KeyEvent.KEYCODE_MEDIA_PAUSE);
                                pendingSingleTapRunnable = () -> {
                                    pendingSingleTapRunnable = null;
                                    if (forcePlay) {
                                        dispatchAction("play", -1);
                                    } else if (forcePause) {
                                        dispatchAction("pause", -1);
                                    } else {
                                        dispatchAction(currentPlaying ? "pause" : "play", -1);
                                    }
                                };
                                mainHandler.postDelayed(pendingSingleTapRunnable, 340L);
                                return true;
                            }
                        }
                    }
                }
                return super.onMediaButtonEvent(mediaButtonEvent);
            }
        });
        mediaSession.setActive(true);
    }

    /**
     * Botón "+" (Siguiente) del intercomunicador del casco:
     * - 1 toque: pasa a la siguiente canción (tras 480ms).
     * - 2 toques rápidos (<= 650ms): abre el micrófono Bluetooth del casco por 7.5s sin re-marcar llamadas
     *   y manteniendo la música en Stereo HD el resto del tiempo.
     */
    private void handleNextButtonTap() {
        long now = System.currentTimeMillis();
        if (now - lastNextTapAtMs <= 1200L) {
            lastNextTapAtMs = 0L;
            if (pendingSingleNextRunnable != null) {
                mainHandler.removeCallbacks(pendingSingleNextRunnable);
                pendingSingleNextRunnable = null;
            }
            launchVoiceCaptureFromIntercom();
        } else {
            lastNextTapAtMs = now;
            if (pendingSingleNextRunnable != null) {
                mainHandler.removeCallbacks(pendingSingleNextRunnable);
            }
            pendingSingleNextRunnable = () -> {
                pendingSingleNextRunnable = null;
                dispatchAction("next", -1);
            };
            mainHandler.postDelayed(pendingSingleNextRunnable, 900L);
        }
    }

    private void launchVoiceCaptureFromIntercom() {
        boolean hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
        if (!hasMic) return;
        Intent intent = new Intent(this, VoiceWakeService.class);
        intent.setAction(VoiceWakeService.ACTION_CAPTURE_ONCE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(this, intent);
        } else {
            startService(intent);
        }
    }

    private void dispatchAction(String action, long seekMs) {
        MediaActionBridge bridge = actionBridge;
        if (bridge != null) {
            bridge.onMediaAction(action, seekMs);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_UPDATE;

        if (ACTION_STOP.equals(action)) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_PLAY.equals(action)) {
            currentPlaying = true;
            dispatchAction("play", -1);
            refreshMediaNotification();
            return START_STICKY;
        }

        if (ACTION_PAUSE.equals(action)) {
            currentPlaying = false;
            dispatchAction("pause", -1);
            refreshMediaNotification();
            return START_STICKY;
        }

        if (ACTION_NEXT.equals(action)) {
            dispatchAction("next", -1);
            return START_STICKY;
        }

        if (ACTION_PREV.equals(action)) {
            dispatchAction("prev", -1);
            return START_STICKY;
        }

        if (intent != null) {
            String title = intent.getStringExtra(EXTRA_TITLE);
            String artist = intent.getStringExtra(EXTRA_ARTIST);
            String artwork = intent.getStringExtra(EXTRA_ARTWORK);
            if (title != null && !title.isEmpty()) currentTitle = title;
            if (artist != null && !artist.isEmpty()) currentArtist = artist;
            currentPlaying = intent.getBooleanExtra(EXTRA_PLAYING, currentPlaying);
            currentDurationMs = intent.getLongExtra(EXTRA_DURATION_MS, currentDurationMs);
            currentPositionMs = intent.getLongExtra(EXTRA_POSITION_MS, currentPositionMs);
            currentHasNext = intent.getBooleanExtra(EXTRA_HAS_NEXT, currentHasNext);
            currentHasPrev = intent.getBooleanExtra(EXTRA_HAS_PREV, currentHasPrev);

            String cleanArt = artwork != null ? artwork.trim() : "";
            if (!cleanArt.equals(currentArtworkUrl)) {
                currentArtworkUrl = cleanArt;
                currentArtwork = null;
                if (!cleanArt.isEmpty() && cleanArt.startsWith("http")) {
                    fetchArtworkAsync(cleanArt);
                }
            }
        }

        refreshMediaNotification();
        return START_STICKY;
    }

    private void fetchArtworkAsync(String targetUrl) {
        artworkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(targetUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setDoInput(true);
                conn.connect();
                try (InputStream is = conn.getInputStream()) {
                    Bitmap bmp = BitmapFactory.decodeStream(is);
                    if (bmp != null && targetUrl.equals(currentArtworkUrl)) {
                        currentArtwork = bmp;
                        refreshMediaNotification();
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void refreshMediaNotification() {
        if (mediaSession == null) return;

        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
            | PlaybackStateCompat.ACTION_SEEK_TO;
        if (currentHasPrev) actions |= PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS;

        int state = currentPlaying
            ? PlaybackStateCompat.STATE_PLAYING
            : PlaybackStateCompat.STATE_PAUSED;

        PlaybackStateCompat playbackState = new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(state, Math.max(0L, currentPositionMs), currentPlaying ? 1.0f : 0.0f)
            .build();
        mediaSession.setPlaybackState(playbackState);

        MediaMetadataCompat.Builder metaBuilder = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentArtist);
        if (currentDurationMs > 0) {
            metaBuilder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs);
        }
        if (currentArtwork != null) {
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, currentArtwork);
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, currentArtwork);
        }
        mediaSession.setMetadata(metaBuilder.build());

        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private PendingIntent serviceActionIntent(String action, int reqCode) {
        Intent intent = new Intent(this, MediaControlService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, reqCode, intent, flags);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            10,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setLargeIcon(currentArtwork)
            .setContentIntent(contentIntent)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOnlyAlertOnce(true)
            .setOngoing(currentPlaying);

        int actionIdx = 0;
        int prevIdx = -1;
        int playPauseIdx;
        int nextIdx = -1;

        if (currentHasPrev) {
            builder.addAction(
                android.R.drawable.ic_media_previous,
                "Anterior",
                serviceActionIntent(ACTION_PREV, 11)
            );
            prevIdx = actionIdx++;
        }

        if (currentPlaying) {
            builder.addAction(
                android.R.drawable.ic_media_pause,
                "Pausar",
                serviceActionIntent(ACTION_PAUSE, 12)
            );
        } else {
            builder.addAction(
                android.R.drawable.ic_media_play,
                "Reproducir",
                serviceActionIntent(ACTION_PLAY, 13)
            );
        }
        playPauseIdx = actionIdx++;

        if (currentHasNext) {
            builder.addAction(
                android.R.drawable.ic_media_next,
                "Siguiente",
                serviceActionIntent(ACTION_NEXT, 14)
            );
            nextIdx = actionIdx++;
        }

        MediaStyle style = new MediaStyle().setMediaSession(mediaSession.getSessionToken());
        if (prevIdx != -1 && nextIdx != -1) {
            style.setShowActionsInCompactView(prevIdx, playPauseIdx, nextIdx);
        } else if (nextIdx != -1) {
            style.setShowActionsInCompactView(playPauseIdx, nextIdx);
        } else if (prevIdx != -1) {
            style.setShowActionsInCompactView(prevIdx, playPauseIdx);
        } else {
            style.setShowActionsInCompactView(playPauseIdx);
        }
        builder.setStyle(style);

        return builder.build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "VidHub · Reproducción",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Controles de audio y video en barra de notificaciones y pantalla bloqueada");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        if (pendingSingleTapRunnable != null) {
            mainHandler.removeCallbacks(pendingSingleTapRunnable);
            pendingSingleTapRunnable = null;
        }
        if (pendingSingleNextRunnable != null) {
            mainHandler.removeCallbacks(pendingSingleNextRunnable);
            pendingSingleNextRunnable = null;
        }
        artworkExecutor.shutdownNow();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
