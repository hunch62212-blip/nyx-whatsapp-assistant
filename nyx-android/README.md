# Nyx for Android

Answers "hey Nyx" on an Android phone (made for the Moto G 2025) and replaces Gemini as the phone's assistant.

- "Hey Nyx" is recognized on the phone, offline. Nothing is sent until it hears it.
- Then the sound of your request goes to your Nyx server, which writes it down, answers, and the phone reads the answer aloud.
- Works with the screen off and after a restart. If Nyx asks a question, just answer.
- "Hey Nyx" interrupts it. "Hey Nyx, stop" silences it.
- With Nyx on a Mac too, only the device that heard you clearest answers (`src/wake.ts`).
- Holding the power button or the Ask Nyx quick settings tile works too.

## Install

Turn on USB debugging on the phone (Settings > About phone > tap Build number 7 times, then System > Developer options), plug it in, then:

```bash
./install-phone.sh
```

It downloads what it needs, builds, installs, fills in the server and token, and makes Nyx the default assistant. Tailscale must be on, on the phone.

Server: `NYX_URL` (default is the Dell). With the public server in this repo use port 8787: `NYX_URL=http://<tailscale-ip>:8787`.

## Limits

- The public server does not check whose voice it is: anyone near the phone can ask. The private one only obeys Boss.
- Typed requests need an unlocked phone.
- It caught 7 of 10 recordings of the owner's "hey Nyx" and woke 0 times in 14 minutes of other (computer-read) speech. "Hear me better" in settings makes it catch more and wake by mistake more.
- Listening all day uses some battery. How much on the Moto is not measured yet.

Wake word and speech detection: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and Silero VAD.
