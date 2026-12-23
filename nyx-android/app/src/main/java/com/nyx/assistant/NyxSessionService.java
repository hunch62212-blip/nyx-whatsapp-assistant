package com.nyx.assistant;

import android.content.Intent;
import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;

/** Power button or corner swipe: open the Nyx sheet. */
public class NyxSessionService extends VoiceInteractionSessionService {
    @Override
    public VoiceInteractionSession onNewSession(Bundle args) {
        return new VoiceInteractionSession(this) {
            @Override
            public void onPrepareShow(Bundle a, int flags) {
                setUiEnabled(false);
            }

            @Override
            public void onShow(Bundle a, int flags) {
                super.onShow(a, flags);
                startAssistantActivity(new Intent(getContext(), NyxAssistActivity.class));
                hide();
            }
        };
    }
}
