// Rust-native synthesis for Opal Studio tracks. The browser only needs a normal
// background-safe WAV URL; no JavaScript audio engine is required.

use crate::json::Json;
use crate::util::json_number;

const SAMPLE_RATE: u32 = 22_050;
const CHANNELS: u16 = 2;

pub fn wav_for_track(track: &Json) -> Vec<u8> {
    let duration = json_number(track.get("duration")).max(1.0).min(300.0) as usize;
    let bpm = json_number(track.get("bpm")).max(40.0).min(240.0);
    let chords = frequencies(track.get("chords"));
    let bass = frequencies(track.get("bass")).into_iter().next().unwrap_or_default();
    let lead = frequencies(track.get("lead")).into_iter().next().unwrap_or_default();
    let chord_default = vec![220.0, 277.18, 329.63];
    let bass_default = vec![55.0];
    let lead_default = vec![440.0, 554.37, 659.25];
    let chords = if chords.is_empty() { vec![chord_default] } else { chords };
    let bass = if bass.is_empty() { bass_default } else { bass };
    let lead = if lead.is_empty() { lead_default } else { lead };
    let sample_count = duration * SAMPLE_RATE as usize;
    let data_len = sample_count * CHANNELS as usize * 2;
    let mut wav = Vec::with_capacity(44 + data_len);
    wav.extend_from_slice(b"RIFF");
    put_u32(&mut wav, (36 + data_len) as u32);
    wav.extend_from_slice(b"WAVEfmt ");
    put_u32(&mut wav, 16);
    put_u16(&mut wav, 1);
    put_u16(&mut wav, CHANNELS);
    put_u32(&mut wav, SAMPLE_RATE);
    put_u32(&mut wav, SAMPLE_RATE * CHANNELS as u32 * 2);
    put_u16(&mut wav, CHANNELS * 2);
    put_u16(&mut wav, 16);
    wav.extend_from_slice(b"data");
    put_u32(&mut wav, data_len as u32);

    let beat = 60.0 / bpm;
    let bar = beat * 4.0;
    let tau = std::f64::consts::PI * 2.0;
    for index in 0..sample_count {
        let t = index as f64 / SAMPLE_RATE as f64;
        let bar_index = (t / bar) as usize;
        let chord = &chords[bar_index % chords.len()];
        let bass_frequency = bass[bar_index % bass.len()];
        let chord_phase = (t % bar) / bar;
        let chord_envelope = (chord_phase * std::f64::consts::PI).sin().max(0.0);
        let mut left = 0.0;
        let mut right = 0.0;
        for (note_index, frequency) in chord.iter().enumerate() {
            let vibrato = 1.0 + 0.002 * (tau * 0.23 * t).sin();
            let wave = (tau * frequency * vibrato * t).sin();
            let overtone = (tau * frequency * 2.0 * t).sin() * 0.18;
            let gain = 0.042 / (chord.len() as f64).sqrt() * chord_envelope;
            left += (wave + overtone) * gain * if note_index % 2 == 0 { 1.0 } else { 0.82 };
            right += (wave - overtone) * gain * if note_index % 2 == 0 { 0.82 } else { 1.0 };
        }
        let bass_wave = (tau * bass_frequency * t).sin();
        let bass_envelope = 0.55 + 0.45 * (tau * t / (beat * 2.0)).cos();
        left += bass_wave * 0.12 * bass_envelope;
        right += bass_wave * 0.12 * bass_envelope;

        let step = (t / (beat * 0.5)) as usize;
        let step_phase = (t % (beat * 0.5)) / (beat * 0.5);
        let lead_frequency = lead[(bar_index * 3 + step) % lead.len()];
        let lead_envelope = (-step_phase * 4.0).exp() * (1.0 - step_phase * 0.25);
        let lead_wave = (tau * lead_frequency * t).sin() + 0.25 * (tau * lead_frequency * 2.0 * t).sin();
        left += lead_wave * 0.055 * lead_envelope;
        right += lead_wave * 0.048 * lead_envelope;

        // A soft kick on the first and third beats keeps the Studio tracks rhythmic
        // without requiring a browser AudioContext or a native audio dependency.
        let kick_phase = (t % (beat * 2.0)) / (beat * 2.0);
        if kick_phase < 0.18 {
            let kick = (tau * (95.0 - 55.0 * kick_phase / 0.18) * t).sin() * (1.0 - kick_phase / 0.18);
            left += kick * 0.16; right += kick * 0.16;
        }
        let fade_in = (t / 0.04).min(1.0);
        let fade_out = ((duration as f64 - t) / 0.15).min(1.0).max(0.0);
        let gain = fade_in * fade_out * 0.82;
        push_sample(&mut wav, left * gain);
        push_sample(&mut wav, right * gain);
    }
    wav
}

fn frequencies(value: Option<&Json>) -> Vec<Vec<f64>> {
    match value {
        Some(Json::Array(rows)) if rows.iter().all(|row| matches!(row, Json::Number(_))) => {
            vec![rows.iter().filter_map(Json::as_f64).collect()]
        }
        Some(Json::Array(rows)) => rows.iter().map(|row| {
            row.as_array().unwrap_or(&[]).iter().filter_map(Json::as_f64).collect()
        }).collect(),
        Some(Json::Number(number)) => vec![vec![*number]],
        _ => Vec::new(),
    }
}

fn push_sample(output: &mut Vec<u8>, value: f64) {
    let sample = value.clamp(-1.0, 1.0);
    let integer = if sample < 0.0 { sample * 32768.0 } else { sample * 32767.0 } as i16;
    output.extend_from_slice(&integer.to_le_bytes());
}
fn put_u16(output: &mut Vec<u8>, value: u16) { output.extend_from_slice(&value.to_le_bytes()); }
fn put_u32(output: &mut Vec<u8>, value: u32) { output.extend_from_slice(&value.to_le_bytes()); }
