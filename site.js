const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const icon = name => '<svg aria-hidden="true"><use href="#' + name + '"/></svg>';
const menu = $('.menu');
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  $('nav').classList.toggle('open', open);
}
menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true');
document.addEventListener('click', e => {
  if (!menu.contains(e.target)) setMenu(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') setMenu(false);
});
$('.setup').onclick = () => $('#setup').open = true;

const screenImage = $('.screen img');
const dialog = $('dialog');
for (const feature of $$('.features details')) {
  feature.addEventListener('toggle', () => {
    if (!feature.open) return;
    for (const other of $$('.features details')) if (other !== feature) other.open = false;
    const sampler = feature.dataset.image === 'sampler';
    screenImage.src = 'assets/' + feature.dataset.image + '.png';
    screenImage.alt = sampler ? 'A recording sliced across the sampler pads in Music Maker' : 'Seven tracks and the piano roll in Music Maker';
    $('#screen-label').textContent = sampler ? 'Sampler · Figure Eight' : 'Piano roll · Frostfield';
  });
}
$('.screen').onclick = () => {
  $('img',dialog).src = screenImage.src;
  $('img',dialog).alt = screenImage.alt;
  dialog.showModal();
};
dialog.onclick = e => { if (e.target.tagName !== 'IMG') dialog.close(); };

const titles = {
  frostfield:'Frostfield', piano:'Frostfield · Piano', theme:'Frostfield · Full mix',
  library:'Flooded Library', light:'Last Lighthouse', original:'Original four bars', edited:'Edited four bars'
};
const clock = t => Math.floor(t/60) + ':' + String(Math.floor(t%60)).padStart(2,'0');
let active;
class Player {
  constructor(el) {
    this.el = el;
    this.button = $('.play', el);
    this.wave = $('.wave', el);
    this.percent = 0;
    if (this.wave) {
      this.wave.innerHTML = '<canvas aria-hidden="true"></canvas><input type="range" min="0" max="1000" value="0">';
      this.canvas = $('canvas', el);
      new ResizeObserver(() => this.draw()).observe(this.wave);
    }
    this.slider = $('input',el);
    this.slider.oninput = () => this.seek(this.slider.value / 1000);
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.onended = () => {
      this.pause();
      this.seek(0);
    };
    this.audio.onpause = () => { if (this.audio.paused) this.pause(); };
    this.button.onclick = () => this.playing ? this.pause() : this.play();
    this.change(el.dataset.audio);
  }
  change(id, fraction = 0, resume = false) {
    this.pause();
    this.id = id;
    this.offset = recordings[id].offset || 0;
    this.el.dataset.audio = id;
    this.duration = recordings[id].duration;
    this.audio.src = 'assets/' + (id === 'theme' ? 'frostfield' : id) + '.mp3';
    this.slider.setAttribute('aria-label','Seek in ' + titles[id]);
    this.seek(fraction);
    this.label();
    if (resume) this.play();
  }
  label() {
    this.button.innerHTML = icon(this.playing ? 'pause' : 'play');
    this.button.setAttribute('aria-label',(this.playing ? 'Pause ' : 'Play ') + titles[this.id]);
  }
  seek(fraction) {
    this.audio.currentTime = this.offset + fraction * this.duration;
    this.position(fraction);
  }
  position(fraction) {
    this.percent = fraction;
    this.slider.value = Math.round(fraction * 1000);
    const current = clock(fraction * this.duration);
    const total = clock(this.duration);
    this.slider.setAttribute('aria-valuetext',current + ' of ' + total);
    $('.time',this.el).textContent = current + ' / ' + total;
    if (this.wave) this.draw();
    else this.el.style.setProperty('--fraction',fraction);
  }
  draw() {
    const c = this.canvas;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w*dpr) || c.height !== Math.round(h*dpr)) {
      c.width = Math.round(w*dpr);
      c.height = Math.round(h*dpr);
    }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const values = recordings[this.id].wave;
    const count = Math.floor(w/3.6);
    for (let i=0; i<count; i++) {
      const height = Math.max(3, h * (values[Math.floor(i/count*values.length)]/100)**1.55);
      ctx.fillStyle = i/count < this.percent ? '#e7442c' : '#575d7b';
      ctx.beginPath();
      ctx.roundRect(i*w/count,(h-height)/2,2.1,height,1);
      ctx.fill();
    }
  }
  play() {
    if (active && active !== this) active.pause();
    if (this.percent >= .999) this.seek(0);
    active = this;
    this.playing = true;
    this.label();
    $('#error').hidden = true;
    this.audio.play().catch(err => {
      if (err.name !== 'AbortError') {
        this.pause();
        $('#error').hidden = false;
      }
    });
    const tick = () => {
      if (!this.playing) return;
      const seconds = this.audio.currentTime - this.offset;
      if (seconds >= this.duration) {
        this.pause();
        this.seek(0);
        return;
      }
      this.position(Math.max(0,seconds/this.duration));
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.audio.pause();
    cancelAnimationFrame(this.frame);
    this.label();
  }
}
const players = $$('.player').map(el => new Player(el));
$('.full-song').onclick = () => {
  const full = players.find(p => p.id === 'frostfield');
  full.seek(0);
  if (!full.playing) full.play();
};
// Keep the excerpt bounded when the browser throttles animation frames.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && active?.id === 'theme') active.pause();
});
const comparison = players.find(p => p.el.matches('.compare'));
for (const tab of $$('.choice button')) {
  tab.onclick = () => {
    const id = tab.dataset.track;
    if (id === comparison.id) return;
    for (const other of $$('.choice button')) other.setAttribute('aria-pressed', String(other === tab));
    comparison.change(id, comparison.percent, comparison.playing);
    $('.compare strong').textContent = titles[id];
    $('#tempo').textContent = recordings[id].bpm + ' BPM';
  };
}

for (const track of roll) {
  const lane = document.createElement('div');
  lane.className = 'lane';
  lane.innerHTML = '<b>' + track.name + '</b>';
  const pitches = track.notes.map(n => n[1]);
  const top = Math.max(...pitches), bottom = Math.min(...pitches);
  for (const [beat, pitch, duration] of track.notes) {
    const note = document.createElement('i');
    if (track === roll[0] && beat >= 4 && beat < 8) note.classList.add('removed');
    note.style.cssText = 'left:' + (beat/16*100) + '%;width:calc(' + (duration/16*100) + '% - 1.5px);top:' + (10+70*(top-pitch)/(top-bottom)) + '%';
    lane.append(note);
  }
  $('.lanes').append(lane);
}
const editor = players.find(p => p.el.matches('.editor'));
function showEdit(edited) {
  editor.el.classList.toggle('edited',edited);
  $('#edit').innerHTML = edited ? icon('undo') + 'Undo edit' : icon('spark') + 'Try edit';
  $('#feedback').textContent = edited ? 'Three flute notes removed in bar 2. Strings and bass unchanged.' : 'Try a sample edit on three tracks from the song.';
}
function applyEdit(edited) {
  editor.change(edited ? 'edited' : 'original', 0, true);
  showEdit(edited);
}
showEdit(false);
$('#edit').onclick = () => applyEdit(editor.id === 'original');
editor.el.onkeydown = e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && editor.id === 'edited') {
    e.preventDefault();
    applyEdit(false);
  }
};
