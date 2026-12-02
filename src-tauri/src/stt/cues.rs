//! Short synthesized dictation cues, played natively so they do not depend on
//! the webview's media stack (WebKitGTK plays Web Audio only with
//! gst-plugins-good installed). Start rises a fifth, stop mirrors it, done
//! resolves up to the octave.

use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cue {
    Start,
    Stop,
    Done,
}

/// (frequency Hz, offset s, decay s) per note.
fn notes(cue: Cue) -> [(f32, f32, f32); 2] {
    match cue {
        Cue::Start => [(659.25, 0.0, 0.2), (987.77, 0.075, 0.3)],
        Cue::Stop => [(987.77, 0.0, 0.2), (659.25, 0.075, 0.3)],
        Cue::Done => [(987.77, 0.0, 0.22), (1318.51, 0.09, 0.55)],
    }
}

/// (frequency ratio, level, share of the decay): a quiet, fast-fading octave
/// partial gives the sine a soft glass/mallet tone.
const PARTIALS: [(f32, f32, f32); 2] = [(1.0, 1.0, 1.0), (2.0, 0.12, 1.0 / 3.0)];
const VOLUME: f32 = 0.14;
const ATTACK: f32 = 0.005;
/// Exponential decay target, as a fraction of the peak (-80 dB).
const FLOOR: f32 = 0.0001;

fn render(cue: Cue, rate: f32) -> Vec<f32> {
    let notes = notes(cue);
    let length = notes.iter().map(|&(_, o, d)| o + d).fold(0.0, f32::max) + 0.02;
    let mut out = vec![0.0; (length * rate) as usize];
    for (frequency, offset, decay) in notes {
        for (ratio, level, share) in PARTIALS {
            let peak = VOLUME * level;
            let end = decay * share;
            let start = (offset * rate) as usize;
            for (i, sample) in out[start..].iter_mut().enumerate() {
                let t = i as f32 / rate;
                if t >= end {
                    break;
                }
                let gain = if t < ATTACK {
                    peak * t / ATTACK
                } else {
                    peak * FLOOR.powf((t - ATTACK) / (end - ATTACK))
                };
                *sample += gain * (std::f32::consts::TAU * frequency * ratio * t).sin();
            }
        }
    }
    out
}

/// Queues a cue. Cues play one after another, so a fast "done" never blurs
/// into the "stop" before it; failures only skip the sound.
pub fn play(cue: Cue) {
    static QUEUE: OnceLock<mpsc::Sender<Cue>> = OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            for cue in receiver {
                if let Err(error) = play_now(cue) {
                    eprintln!("lomi: dictation cue failed: {error}");
                }
            }
        });
        sender
    });
    let _ = queue.send(cue);
}

fn play_now(cue: Cue) -> Result<(), String> {
    let device = cpal::default_host()
        .default_output_device()
        .ok_or("no output device")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let rate = config.sample_rate() as f32;
    let samples = render(cue, rate);
    let duration = Duration::from_secs_f32(samples.len() as f32 / rate);
    let channels = usize::from(config.channels());
    let samples = samples.into_iter();
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => output::<f32>(&device, &config, channels, samples),
        cpal::SampleFormat::I16 => output::<i16>(&device, &config, channels, samples),
        cpal::SampleFormat::U16 => output::<u16>(&device, &config, channels, samples),
        other => return Err(format!("unsupported output format {other:?}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    // The stream stops when dropped; keep it until the cue has been heard.
    std::thread::sleep(duration + Duration::from_millis(100));
    Ok(())
}

fn output<T: cpal::SizedSample + cpal::FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    channels: usize,
    mut samples: impl Iterator<Item = f32> + Send + 'static,
) -> Result<cpal::Stream, String> {
    device
        .build_output_stream(
            config.config(),
            move |data: &mut [T], _: &_| {
                for frame in data.chunks_mut(channels) {
                    frame.fill(T::from_sample(samples.next().unwrap_or(0.0)));
                }
            },
            |_| {},
            None,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cues_are_short_quiet_and_start_silent() {
        for cue in [Cue::Start, Cue::Stop, Cue::Done] {
            let pcm = render(cue, 48_000.0);
            assert!(pcm.len() > 10_000 && pcm.len() < 48_000);
            assert_eq!(pcm[0], 0.0);
            let peak = pcm.iter().fold(0.0f32, |m, s| m.max(s.abs()));
            assert!(peak > 0.1 && peak < 0.2, "{peak}");
        }
    }
}
