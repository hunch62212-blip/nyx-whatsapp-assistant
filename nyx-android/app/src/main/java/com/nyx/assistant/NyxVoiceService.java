package com.nyx.assistant;

import android.service.voice.VoiceInteractionService;

/** Android keeps this bound while Nyx is the default assistant, also after a restart, so it can switch the ear on. */
public class NyxVoiceService extends VoiceInteractionService {
    @Override
    public void onReady() {
        super.onReady();
        NyxService.startWakeWord(this);
    }
}
