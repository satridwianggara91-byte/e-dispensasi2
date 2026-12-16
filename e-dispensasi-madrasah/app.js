import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { 
  getFirestore, collection, addDoc, updateDoc, doc, 
  onSnapshot, query, orderBy, setDoc, getDocs 
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

/**
 * Sistem Dispensasi Berbasis Web (E-Dispensasi Madrasah)
 * Mendukung Firebase Firestore Real-Time serta Fallback LocalStorage Sync
 * sehingga langsung berjalan mulus tanpa error meskipun config belum diisi.
 */
class DispensasiApp {
  constructor() {
    this.STORAGE_KEYS = {
      DISPENSATIONS: 'edisp_dispensations_v1',
      STUDENTS: 'edisp_students_v1',
      SESSION: 'edisp_active_session_v1',
      FIREBASE_CFG: 'edisp_firebase_config_v1'
    };

    // Akun Guru / Pengonfirmasi (Kredensial internal tanpa ditampilkan di UI)
    this.TEACHERS_DB = [
      {
        nip: '198504122010011005',
        username: 'admin',
        password: 'adminwaka123',
        name: 'admin',
        role: 'Administrator & Pengonfirmasi Dispensasi'
      }
    ];

    this.state = {
      role: null, // 'student' | 'teacher'
      currentUser: null,
      dispensations: [],
      selectedDispensationId: null,
      currentLocation: null,
      isFirebaseConnected: false,
      db: null
    };

    this.init();
  }

  async init() {
    // Mulai jam WIB real-time
    this.startWibClock();

    // Sinkronisasi antar-tab browser untuk mode lokal real-time
    window.addEventListener('storage', (e) => {
      if (e.key === this.STORAGE_KEYS.DISPENSATIONS && !this.state.isFirebaseConnected) {
        this.loadLocalDispensations();
        this.refreshCurrentView();
      }
    });

    // Coba hubungkan Firebase jika user sudah menyimpan firebaseConfig
    await this.initDatabase();

    // Set default tanggal pengajuan ke hari ini (format YYYY-MM-DD WIB)
    const todayStr = this.getWibDateString(0);
    const dispDateInput = document.getElementById('disp-date');
    if (dispDateInput) {
      dispDateInput.value = todayStr;
    }

    // Pulihkan sesi login jika ada
    this.restoreSession();
  }

  // =========================================================================
  // UTILITAS WAKTU WIB (UTC+7)
  // =========================================================================
  // Menjalankan jam digital standar Waktu Indonesia Barat (UTC+7) secara akurat terlepas dari
  // pengaturan jam perangkat pengguna, memulihkan sesi masuk (session),
  // serta mengaktifkan pendengar perubahan penyimpanan lokal antar-tab browser.
  getWibNow() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc + (3600000 * 7));
  }

  getWibDateString(offsetDays = 0) {
    const wib = this.getWibNow();
    wib.setDate(wib.getDate() + offsetDays);
    const yyyy = wib.getFullYear();
    const mm = String(wib.getMonth() + 1).padStart(2, '0');
    const dd = String(wib.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  formatDisplayDate(dateStr) {
    if (!dateStr) return '-';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parseInt(parts[2], 10)} ${months[parseInt(parts[1], 10) - 1]} ${parts[0]}`;
  }

  startWibClock() {
    const updateClock = () => {
      const wib = this.getWibNow();
      const hh = String(wib.getHours()).padStart(2, '0');
      const mm = String(wib.getMinutes()).padStart(2, '0');
      const ss = String(wib.getSeconds()).padStart(2, '0');
      const el = document.getElementById('live-clock-wib');
      if (el) el.textContent = `${hh}:${mm}:${ss} WIB`;
    };
    updateClock();
    setInterval(updateClock, 1000);
  }

  // =========================================================================
  // INISIALISASI DATABASE (FIREBASE FIRESTORE + FALLBACK LOKAL REAL-TIME)
  // =========================================================================
  async initDatabase() {
    const savedCfgRaw = localStorage.getItem(this.STORAGE_KEYS.FIREBASE_CFG);
    if (savedCfgRaw) {
      try {
        const firebaseConfig = JSON.parse(savedCfgRaw);
        const fbApp = initializeApp(firebaseConfig);
        const db = getFirestore(fbApp);
        this.state.db = db;
        this.state.isFirebaseConnected = true;

        // Update UI Badge
        this.updateDbBadge(true);

        // Seed data awal jika koleksi dispensations masih kosong
        const snap = await getDocs(collection(db, 'dispensations'));
        if (snap.empty) {
          const seeds = this.generateDummyDispensations();
          for (const item of seeds) {
            const { id, ...cleanData } = item;
            await addDoc(collection(db, 'dispensations'), cleanData);
          }
        }

        // Listener Real-Time Firestore
        const q = query(collection(db, 'dispensations'), orderBy('createdAt', 'desc'));
        onSnapshot(q, (snapshot) => {
          this.state.dispensations = snapshot.docs.map(d => ({
            id: d.id,
            ...d.data()
          }));
          this.refreshCurrentView();
        }, (err) => {
          console.error('Firestore listener error:', err);
          this.showToast('Koneksi Firestore terganggu, beralih ke mode lokal.', 'warning');
          this.fallbackToLocalMode();
        });
        return;
      } catch (error) {
        console.error('Gagal inisialisasi Firebase:', error);
        this.showToast('Konfigurasi Firebase tidak valid. Menggunakan Mode Demo Real-Time.', 'warning');
      }
    }

    this.fallbackToLocalMode();
  }

  fallbackToLocalMode() {
    this.state.isFirebaseConnected = false;
    this.state.db = null;
    this.updateDbBadge(false);

    if (!localStorage.getItem(this.STORAGE_KEYS.DISPENSATIONS)) {
      const seeds = this.generateDummyDispensations();
      localStorage.setItem(this.STORAGE_KEYS.DISPENSATIONS, JSON.stringify(seeds));
    }
    this.loadLocalDispensations();
  }

  loadLocalDispensations() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.DISPENSATIONS);
      this.state.dispensations = raw ? JSON.parse(raw) : [];
      this.state.dispensations.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    } catch (e) {
      this.state.dispensations = [];
    }
  }

  saveLocalDispensations() {
    localStorage.setItem(this.STORAGE_KEYS.DISPENSATIONS, JSON.stringify(this.state.dispensations));
  }

  updateDbBadge(isCloud) {
    const btn = document.getElementById('db-status-btn');
    const dot = document.getElementById('db-status-dot');
    const text = document.getElementById('db-status-text');
    if (!btn) return;

    if (isCloud) {
      btn.className = 'flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100';
      dot.className = 'w-2 h-2 rounded-full bg-emerald-500 pulse-live';
      text.textContent = 'Firestore Terhubung';
    } else {
      btn.className = 'flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100';
      dot.className = 'w-2 h-2 rounded-full bg-amber-500 pulse-live';
      text.textContent = 'Mode Demo Real-Time';
    }
  }

  generateDummyDispensations() {
    const today = this.getWibDateString(0);
    const yesterday = this.getWibDateString(-1);
    const twoDaysAgo = this.getWibDateString(-2);

    return [
      {
        id: 'disp_demo_1',
        nism: '240105',
        studentName: 'Muhammad Rafi Al-Ghifari',
        studentClass: 'XI-2',
        dispensationDate: today,
        category: 'Lomba / Kompetisi',
        reason: 'Mengikuti Seleksi Kompetisi Sains Madrasah (KSM) Tingkat Kota Bidang Fisika Terintegrasi.',
        startTime: '07:30',
        endTime: '14:30',
        competitionDateTime: `${today}T08:00`,
        competitionVenue: 'Aula Kantor Kemenag Kota',
        submissionTimingStatus: 'Tepat Waktu (H-1)',
        isLateSubmission: false,
        submittedAtLabel: `${this.formatDisplayDate(yesterday)}, 15:20 WIB`,
        createdAt: new Date(Date.now() - 18 * 3600 * 1000).toISOString(),
        location: {
          latitude: -7.257472,
          longitude: 112.752088,
          accuracy: 18,
          timestamp: `${this.formatDisplayDate(yesterday)} 15:20 WIB`,
          source: 'GPS Perangkat'
        },
        status: 'PENDING',
        teacherNote: '',
        confirmedBy: '',
        confirmedAt: ''
      },
      {
        id: 'disp_demo_2',
        nism: '240218',
        studentName: 'Aisyah Putri Azzahra',
        studentClass: 'XII-1',
        dispensationDate: today,
        category: 'Kegiatan OSIS / Ekstrakurikuler',
        reason: 'Koordinasi panitia persiapan Pekan Olahraga dan Seni Madrasah (PORSENI) dengan pembina.',
        startTime: '09:00',
        endTime: '12:30',
        competitionDateTime: '',
        competitionVenue: '',
        submissionTimingStatus: 'Tepat Waktu (<= 07:00 WIB)',
        isLateSubmission: false,
        submittedAtLabel: `${this.formatDisplayDate(today)}, 06:42 WIB`,
        createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
        location: {
          latitude: -7.258110,
          longitude: 112.751940,
          accuracy: 12,
          timestamp: `${this.formatDisplayDate(today)} 06:42 WIB`,
          source: 'GPS Perangkat'
        },
        status: 'PENDING',
        teacherNote: '',
        confirmedBy: '',
        confirmedAt: ''
      },
      {
        id: 'disp_demo_3',
        nism: '240105',
        studentName: 'Muhammad Rafi Al-Ghifari',
        studentClass: 'XI-2',
        dispensationDate: yesterday,
        category: 'Tugas Delegasi Madrasah',
        reason: 'Pembinaan intensif tim olimpiade KSM bersama dosen pembimbing.',
        startTime: '10:00',
        endTime: '14:00',
        competitionDateTime: '',
        competitionVenue: '',
        submissionTimingStatus: 'Tepat Waktu (H-1)',
        isLateSubmission: false,
        submittedAtLabel: `${this.formatDisplayDate(twoDaysAgo)}, 16:10 WIB`,
        createdAt: new Date(Date.now() - 28 * 3600 * 1000).toISOString(),
        location: {
          latitude: -7.257472,
          longitude: 112.752088,
          accuracy: 15,
          timestamp: `${this.formatDisplayDate(twoDaysAgo)} 16:10 WIB`,
          source: 'GPS Perangkat'
        },
        status: 'APPROVED',
        teacherNote: 'Diizinkan mengikuti pembinaan KSM, harap menyusul catatan materi pelajaran.',
        confirmedBy: 'admin',
        confirmedAt: `${this.formatDisplayDate(yesterday)}, 10:02 WIB`
      },
      {
        id: 'disp_demo_4',
        nism: '240312',
        studentName: 'Fadhil Rahman Hakim',
        studentClass: 'X-10',
        dispensationDate: twoDaysAgo,
        category: 'Lomba / Kompetisi',
        reason: 'Pertandingan Futsal Antar Pelajar Tingkat Regional.',
        startTime: '08:00',
        endTime: '15:00',
        competitionDateTime: `${twoDaysAgo}T09:00`,
        competitionVenue: 'GOR Pancasila',
        submissionTimingStatus: 'Tepat Waktu (H-1)',
        isLateSubmission: false,
        submittedAtLabel: `${this.formatDisplayDate(twoDaysAgo)}, 06:30 WIB`,
        createdAt: new Date(Date.now() - 50 * 3600 * 1000).toISOString(),
        location: {
          latitude: -7.261200,
          longitude: 112.748900,
          accuracy: 22,
          timestamp: `${this.formatDisplayDate(twoDaysAgo)} 06:30 WIB`,
          source: 'GPS Perangkat'
        },
        status: 'APPROVED',
        teacherNote: 'ACC sesuai surat tugas tim olahraga madrasah.',
        confirmedBy: 'admin',
        confirmedAt: `${this.formatDisplayDate(twoDaysAgo)}, 10:00 WIB`
      }
    ];
  }

  // =========================================================================
  // VALIDASI BATAS JAM DISPENSASI (MULAI: 07:00-10:00, SELESAI: 12:00-15:00)
  // =========================================================================
  validateDispensationTimeWindow(startTime, endTime) {
    if (!startTime || !endTime) {
      return { valid: false, message: 'Jam mulai dan jam selesai dispensasi wajib diisi.' };
    }
    if (startTime < '07:00' || startTime > '10:00') {
      return {
        valid: false,
        message: `Jam mulai dispensasi (${startTime} WIB) di luar batas yang diizinkan! Harus antara pukul 07:00 hingga 10:00 WIB.`
      };
    }
    if (endTime < '12:00' || endTime > '15:00') {
      return {
        valid: false,
        message: `Jam selesai dispensasi (${endTime} WIB) di luar batas yang diizinkan! Harus antara pukul 12:00 hingga 15:00 WIB.`
      };
    }
    if (startTime >= endTime) {
      return {
        valid: false,
        message: 'Jam selesai dispensasi harus lebih akhir dari jam mulai.'
      };
    }
    return { valid: true, message: '' };
  }

  validateTimeRangeInputs(startInputId, endInputId) {
    const startEl = document.getElementById(startInputId);
    const endEl = document.getElementById(endInputId);
    if (!startEl || !endEl) return;

    if (startEl.value && (startEl.value < '07:00' || startEl.value > '10:00')) {
      this.showToast('Jam mulai dispensasi hanya diperbolehkan antara 07:00 (minimum) sampai 10:00 (maksimum) WIB.', 'warning');
    }
    if (endEl.value && (endEl.value < '12:00' || endEl.value > '15:00')) {
      this.showToast('Jam selesai dispensasi hanya diperbolehkan antara 12:00 (minimum) sampai 15:00 (maksimum) WIB.', 'warning');
    }
  }

  // =========================================================================
  // HALAMAN 1: LOGIKA LOGIN & VALIDASI NISM 6 DIGIT
  // =========================================================================
  selectLoginRole(role) {
    const cardStudent = document.getElementById('role-card-student');
    const cardTeacher = document.getElementById('role-card-teacher');
    const badgeStudent = document.getElementById('badge-role-student');
    const badgeTeacher = document.getElementById('badge-role-teacher');
    const formStudent = document.getElementById('form-login-student');
    const formTeacher = document.getElementById('form-login-teacher');

    if (role === 'student') {
      cardStudent.className = 'text-left p-5 rounded-2xl border-2 border-madrasah-600 bg-white shadow-md transition-all flex items-center gap-4 group';
      cardTeacher.className = 'text-left p-5 rounded-2xl border-2 border-slate-200 bg-white hover:border-slate-300 transition-all flex items-center gap-4 group';
      badgeStudent.classList.remove('hidden');
      badgeTeacher.classList.add('hidden');
      formStudent.classList.remove('hidden');
      formTeacher.classList.add('hidden');
    } else {
      cardTeacher.className = 'text-left p-5 rounded-2xl border-2 border-slate-800 bg-white shadow-md transition-all flex items-center gap-4 group';
      cardStudent.className = 'text-left p-5 rounded-2xl border-2 border-slate-200 bg-white hover:border-slate-300 transition-all flex items-center gap-4 group';
      badgeTeacher.classList.remove('hidden');
      badgeStudent.classList.add('hidden');
      formTeacher.classList.remove('hidden');
      formStudent.classList.add('hidden');
    }
  }

  validateNismLive(inputEl) {
    // Hanya izinkan karakter angka 0-9
    inputEl.value = inputEl.value.replace(/[^0-9]/g, '');
    const helper = document.getElementById('nism-helper');
    const isValid = /^[0-9]{6}$/.test(inputEl.value);

    if (inputEl.value.length === 0) {
      inputEl.classList.remove('border-rose-500', 'border-emerald-500');
      helper.className = 'text-[11px] text-slate-500 mt-1 flex items-center gap-1';
      helper.innerHTML = '<i class="ph-fill ph-info"></i> Wajib tepat 6 digit angka (0–9).';
    } else if (isValid) {
      inputEl.classList.remove('border-rose-500');
      inputEl.classList.add('border-emerald-500');
      helper.className = 'text-[11px] text-emerald-600 font-semibold mt-1 flex items-center gap-1';
      helper.innerHTML = '<i class="ph-fill ph-check-circle"></i> Format NISM valid (6 digit angka).';
    } else {
      inputEl.classList.remove('border-emerald-500');
      inputEl.classList.add('border-rose-500');
      helper.className = 'text-[11px] text-rose-600 font-semibold mt-1 flex items-center gap-1';
      helper.innerHTML = `<i class="ph-fill ph-warning-circle"></i> Kurang ${6 - inputEl.value.length} digit lagi (wajib 6 digit).`;
    }
  }

  fillDemoStudent() {
    const nismEl = document.getElementById('student-nism');
    nismEl.value = '240105';
    this.validateNismLive(nismEl);
    document.getElementById('student-name').value = 'Muhammad Rafi Al-Ghifari';
    document.getElementById('student-class').value = 'XI-2';
    this.showToast('Data siswa contoh berhasil diisikan.', 'info');
  }

  async handleStudentLogin(e) {
    e.preventDefault();
    const nism = document.getElementById('student-nism').value.trim();
    const name = document.getElementById('student-name').value.trim();
    const studentClass = document.getElementById('student-class').value.trim();

    // Validasi ketat NISM tepat 6 digit angka
    if (!/^[0-9]{6}$/.test(nism)) {
      this.showToast('NISM harus terdiri dari tepat 6 digit angka (0–9)!', 'error');
      document.getElementById('student-nism').focus();
      return;
    }
    if (!name || !studentClass) {
      this.showToast('Harap lengkapi Nama Lengkap dan Kelas Anda.', 'error');
      return;
    }

    const studentProfile = {
      nism,
      name,
      studentClass,
      lastLogin: new Date().toISOString()
    };

    // Simpan profil siswa ke Firestore atau LocalStorage
    if (this.state.isFirebaseConnected && this.state.db) {
      try {
        await setDoc(doc(this.state.db, 'students', nism), studentProfile, { merge: true });
      } catch (err) {
        console.warn('Gagal menyimpan profil siswa ke Firestore:', err);
      }
    } else {
      const students = JSON.parse(localStorage.getItem(this.STORAGE_KEYS.STUDENTS) || '{}');
      students[nism] = studentProfile;
      localStorage.setItem(this.STORAGE_KEYS.STUDENTS, JSON.stringify(students));
    }

    this.state.role = 'student';
    this.state.currentUser = studentProfile;
    localStorage.setItem(this.STORAGE_KEYS.SESSION, JSON.stringify({
      role: 'student',
      user: studentProfile
    }));

    this.enterStudentPortal();
    this.showToast(`Selamat datang, ${name} (${studentClass})!`, 'success');
  }

  handleTeacherLogin(e) {
    e.preventDefault();
    const inputUser = document.getElementById('teacher-username').value.trim();
    const inputPass = document.getElementById('teacher-password').value.trim();

    const matched = this.TEACHERS_DB.find(
      t => (t.username.toLowerCase() === inputUser.toLowerCase() || t.nip === inputUser) &&
           t.password === inputPass
    );

    if (!matched) {
      this.showToast('Username/NIP atau Kata Sandi tidak valid. Silakan periksa kembali.', 'error');
      return;
    }

    this.state.role = 'teacher';
    this.state.currentUser = matched;
    localStorage.setItem(this.STORAGE_KEYS.SESSION, JSON.stringify({
      role: 'teacher',
      user: matched
    }));

    // Bersihkan input password setelah login
    document.getElementById('teacher-password').value = '';

    this.enterTeacherPortal();
    this.showToast(`Berhasil masuk sebagai ${matched.name}`, 'success');
  }

  restoreSession() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS.SESSION);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed.role === 'student' && parsed.user) {
        this.state.role = 'student';
        this.state.currentUser = parsed.user;
        this.enterStudentPortal();
      } else if (parsed.role === 'teacher' && parsed.user) {
        this.state.role = 'teacher';
        this.state.currentUser = parsed.user;
        this.enterTeacherPortal();
      }
    } catch (e) {
      localStorage.removeItem(this.STORAGE_KEYS.SESSION);
    }
  }

  logout() {
    this.state.role = null;
    this.state.currentUser = null;
    this.state.selectedDispensationId = null;
    localStorage.removeItem(this.STORAGE_KEYS.SESSION);
    this.navigateToLogin();
    this.showToast('Anda telah keluar dari sesi akun.', 'info');
  }

  navigateToLogin() {
    document.getElementById('view-login').classList.remove('hidden');
    document.getElementById('view-student-form').classList.add('hidden');
    document.getElementById('view-student-status').classList.add('hidden');
    document.getElementById('view-teacher-dashboard').classList.add('hidden');
    document.getElementById('user-session-badge').classList.add('hidden');
    document.getElementById('user-session-badge').classList.remove('flex');
  }

  // =========================================================================
  // HALAMAN 2 & 3 SISWA: GEOLOCATION, ATURAN WAKTU, SUBMIT & STATUS
  // =========================================================================
  enterStudentPortal() {
    const u = this.state.currentUser;
    document.getElementById('view-login').classList.add('hidden');
    document.getElementById('view-teacher-dashboard').classList.add('hidden');

    // Header badge
    const badge = document.getElementById('user-session-badge');
    badge.classList.remove('hidden');
    badge.classList.add('flex');
    document.getElementById('header-user-name').textContent = u.name;
    document.getElementById('header-user-role').textContent = `Siswa • ${u.studentClass} (${u.nism})`;

    document.getElementById('form-display-nism').textContent = u.nism;
    document.getElementById('form-display-class').textContent = u.studentClass;

    // Evaluasi batas waktu & minta lokasi GPS
    this.evaluateSubmissionDeadline();
    this.toggleCompetitionFields();
    this.requestGeolocation();

    // Tampilkan Halaman 2 (Form Pengajuan)
    this.showStudentPage('form');
  }

  showStudentPage(page) {
    const formView = document.getElementById('view-student-form');
    const statusView = document.getElementById('view-student-status');

    if (page === 'form') {
      formView.classList.remove('hidden');
      statusView.classList.add('hidden');
      this.evaluateSubmissionDeadline();
    } else {
      formView.classList.add('hidden');
      statusView.classList.remove('hidden');
      this.renderStudentStatusPage();
    }
  }

  evaluateSubmissionDeadline() {
    const dispDateVal = document.getElementById('disp-date').value || this.getWibDateString(0);
    const todayStr = this.getWibDateString(0);
    const wibNow = this.getWibNow();
    const currentHour = wibNow.getHours();
    const currentMin = wibNow.getMinutes();

    const banner = document.getElementById('time-rule-banner');
    const pill = document.getElementById('deadline-status-pill');
    const detailMsg = document.getElementById('deadline-detail-msg');

    let statusText = '';
    let isLate = false;

    if (dispDateVal > todayStr) {
      statusText = 'Tepat Waktu (Pengajuan H-1 / Lebih Awal)';
      isLate = false;
      banner.className = 'rounded-2xl border p-4 sm:p-5 bg-emerald-50/90 border-emerald-200 text-emerald-950 flex items-start gap-3.5';
      pill.className = 'px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-600 text-white';
      pill.textContent = 'Sesuai Aturan (H-1)';
      detailMsg.textContent = `Status saat ini: Pengajuan untuk tanggal ${this.formatDisplayDate(dispDateVal)} memenuhi syarat pengajuan sebelum hari H.`;
    } else if (dispDateVal === todayStr) {
      // Maksimal pukul 07:00 WIB pada hari dispensasi
      if (currentHour < 7 || (currentHour === 7 && currentMin === 0)) {
        statusText = 'Tepat Waktu (<= 07:00 WIB)';
        isLate = false;
        banner.className = 'rounded-2xl border p-4 sm:p-5 bg-emerald-50/90 border-emerald-200 text-emerald-950 flex items-start gap-3.5';
        pill.className = 'px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-600 text-white';
        pill.textContent = 'Tepat Waktu (<= 07:00 WIB)';
        detailMsg.textContent = 'Status saat ini: Masih dalam batas waktu pengajuan hari H (sebelum pukul 07:00 WIB).';
      } else {
        statusText = 'Melewati Batas 07:00 WIB (Hari H)';
        isLate = true;
        banner.className = 'rounded-2xl border p-4 sm:p-5 bg-amber-50 border-amber-300 text-amber-950 flex items-start gap-3.5';
        pill.className = 'px-2.5 py-1 rounded-full text-xs font-bold bg-amber-600 text-white';
        pill.textContent = 'Peringatan: Lewat Pukul 07:00 WIB';
        detailMsg.textContent = 'Perhatian: Waktu saat ini sudah melewati batas maksimal pukul 07:00 WIB pada hari dispensasi. Pengajuan tetap dapat dikirim namun akan ditandai "Melewati Batas 07:00 WIB" untuk pertimbangan Guru.';
      }
    } else {
      statusText = 'Tanggal Sudah Berlalu';
      isLate = true;
      banner.className = 'rounded-2xl border p-4 sm:p-5 bg-rose-50 border-rose-200 text-rose-950 flex items-start gap-3.5';
      pill.className = 'px-2.5 py-1 rounded-full text-xs font-bold bg-rose-600 text-white';
      pill.textContent = 'Tanggal Sudah Lewat';
      detailMsg.textContent = 'Peringatan: Tanggal yang Anda pilih sudah terlewat dari tanggal hari ini.';
    }

    return { statusText, isLate };
  }

  toggleCompetitionFields() {
    const category = document.getElementById('disp-category').value;
    const compSection = document.getElementById('competition-section');
    const compDatetime = document.getElementById('comp-datetime');

    if (category === 'Lomba / Kompetisi') {
      compSection.classList.remove('hidden');
      compDatetime.required = true;
    } else {
      compSection.classList.add('hidden');
      compDatetime.required = false;
    }
  }

  requestGeolocation() {
    const statusLabel = document.getElementById('geo-status-label');
    const coordsGrid = document.getElementById('geo-coords-grid');
    const mapsLink = document.getElementById('geo-maps-link');
    const errHint = document.getElementById('geo-error-hint');
    const fallbackBtn = document.getElementById('btn-fallback-location');

    statusLabel.className = 'font-semibold text-sky-700 flex items-center gap-1.5';
    statusLabel.innerHTML = '<i class="ph-fill ph-spinner animate-spin"></i> Mengambil koordinat GPS perangkat...';
    errHint.classList.add('hidden');

    if (!navigator.geolocation) {
      this.handleGeoError('Browser Anda tidak mendukung fitur Geolocation HTML5.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        const wib = this.getWibNow();
        const timeStr = `${this.formatDisplayDate(this.getWibDateString(0))} ${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;

        this.state.currentLocation = {
          latitude: Number(latitude.toFixed(6)),
          longitude: Number(longitude.toFixed(6)),
          accuracy: Math.round(accuracy),
          timestamp: timeStr,
          source: 'GPS Perangkat (Valid)'
        };

        statusLabel.className = 'font-bold text-emerald-700 flex items-center gap-1.5';
        statusLabel.innerHTML = '<i class="ph-fill ph-check-circle text-base"></i> Lokasi perangkat berhasil direkam';
        
        document.getElementById('geo-lat').textContent = this.state.currentLocation.latitude;
        document.getElementById('geo-lng').textContent = this.state.currentLocation.longitude;
        document.getElementById('geo-acc').textContent = `±${this.state.currentLocation.accuracy} meter`;
        document.getElementById('geo-time').textContent = timeStr;

        coordsGrid.classList.remove('hidden');
        coordsGrid.classList.add('grid');

        mapsLink.href = `https://www.google.com/maps?q=${latitude},${longitude}`;
        mapsLink.classList.remove('hidden');
        mapsLink.classList.add('inline-flex');
        fallbackBtn.classList.add('hidden');
      },
      (error) => {
        let msg = 'Izin lokasi ditolak atau sinyal GPS tidak tersedia.';
        if (error.code === 1) msg = 'Akses lokasi ditolak oleh pengguna/browser. Klik tombol "Gunakan Lokasi Madrasah" jika sedang menguji di desktop/iframe.';
        if (error.code === 2) msg = 'Informasi lokasi tidak tersedia dari perangkat.';
        if (error.code === 3) msg = 'Waktu permintaan lokasi habis (timeout).';
        this.handleGeoError(msg);
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  }

  handleGeoError(message) {
    const statusLabel = document.getElementById('geo-status-label');
    const errHint = document.getElementById('geo-error-hint');
    const fallbackBtn = document.getElementById('btn-fallback-location');

    statusLabel.className = 'font-bold text-rose-700 flex items-center gap-1.5';
    statusLabel.innerHTML = '<i class="ph-fill ph-warning-circle text-base"></i> Gagal mendapatkan GPS otomatis';
    errHint.textContent = message;
    errHint.classList.remove('hidden');
    fallbackBtn.classList.remove('hidden');
  }

  useFallbackLocation() {
    const wib = this.getWibNow();
    const timeStr = `${this.formatDisplayDate(this.getWibDateString(0))} ${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;

    this.state.currentLocation = {
      latitude: -7.257472,
      longitude: 112.752088,
      accuracy: 25,
      timestamp: timeStr,
      source: 'Titik Koordinat Area Madrasah (Fallback)'
    };

    const statusLabel = document.getElementById('geo-status-label');
    const coordsGrid = document.getElementById('geo-coords-grid');
    const mapsLink = document.getElementById('geo-maps-link');
    const errHint = document.getElementById('geo-error-hint');

    statusLabel.className = 'font-bold text-amber-700 flex items-center gap-1.5';
    statusLabel.innerHTML = '<i class="ph-fill ph-map-pin text-base"></i> Menggunakan Titik Lokasi Area Madrasah';
    errHint.classList.add('hidden');

    document.getElementById('geo-lat').textContent = this.state.currentLocation.latitude;
    document.getElementById('geo-lng').textContent = this.state.currentLocation.longitude;
    document.getElementById('geo-acc').textContent = `±${this.state.currentLocation.accuracy} meter`;
    document.getElementById('geo-time').textContent = timeStr;

    coordsGrid.classList.remove('hidden');
    coordsGrid.classList.add('grid');

    mapsLink.href = `https://www.google.com/maps?q=-7.257472,112.752088`;
    mapsLink.classList.remove('hidden');
    mapsLink.classList.add('inline-flex');
    this.showToast('Koordinat area madrasah berhasil diterapkan.', 'info');
  }

  async submitDispensation(e) {
    e.preventDefault();

    if (!this.state.currentLocation) {
      this.showToast('Harap aktifkan akses lokasi GPS atau klik tombol "Gunakan Lokasi Madrasah" terlebih dahulu.', 'warning');
      return;
    }

    const dispensationDate = document.getElementById('disp-date').value;
    const category = document.getElementById('disp-category').value;
    const reason = document.getElementById('disp-reason').value.trim();
    const startTime = document.getElementById('disp-start-time').value;
    const endTime = document.getElementById('disp-end-time').value;
    const competitionDateTime = category === 'Lomba / Kompetisi' ? document.getElementById('comp-datetime').value : '';
    const competitionVenue = category === 'Lomba / Kompetisi' ? document.getElementById('comp-venue').value.trim() : '';

    const timeValidation = this.validateDispensationTimeWindow(startTime, endTime);
    if (!timeValidation.valid) {
      this.showToast(timeValidation.message, 'error');
      return;
    }

    const deadlineEval = this.evaluateSubmissionDeadline();
    const wib = this.getWibNow();
    const submittedAtLabel = `${this.formatDisplayDate(this.getWibDateString(0))}, ${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;

    const newRecord = {
      nism: this.state.currentUser.nism,
      studentName: this.state.currentUser.name,
      studentClass: this.state.currentUser.studentClass,
      dispensationDate,
      category,
      reason,
      startTime,
      endTime,
      competitionDateTime,
      competitionVenue,
      submissionTimingStatus: deadlineEval.statusText,
      isLateSubmission: deadlineEval.isLate,
      submittedAtLabel,
      createdAt: new Date().toISOString(),
      location: this.state.currentLocation,
      status: 'PENDING',
      teacherNote: '',
      confirmedBy: '',
      confirmedAt: ''
    };

    // Simpan ke Firestore atau LocalStorage
    if (this.state.isFirebaseConnected && this.state.db) {
      try {
        await addDoc(collection(this.state.db, 'dispensations'), newRecord);
      } catch (err) {
        console.error(err);
        this.showToast('Gagal menyimpan ke Firestore. Silakan periksa koneksi Anda.', 'error');
        return;
      }
    } else {
      newRecord.id = 'disp_' + Date.now();
      this.state.dispensations.unshift(newRecord);
      this.saveLocalDispensations();
    }

    // Reset sebagian form & arahkan ke Halaman 3 Siswa
    document.getElementById('disp-reason').value = '';
    document.getElementById('comp-venue').value = '';
    this.showToast('Pengajuan dispensasi berhasil dikirim! Menunggu konfirmasi pukul 10:00 WIB.', 'success');
    this.showStudentPage('status');
  }

  refreshStudentStatus() {
    if (!this.state.isFirebaseConnected) {
      this.loadLocalDispensations();
    }
    this.renderStudentStatusPage();
    this.showToast('Status persetujuan telah diperbarui.', 'info');
  }

  renderStudentStatusPage() {
    const container = document.getElementById('student-status-container');
    if (!container || !this.state.currentUser) return;

    const mySubmissions = this.state.dispensations.filter(
      d => d.nism === this.state.currentUser.nism
    );

    const badge = document.getElementById('student-notif-badge');
    if (badge) {
      if (mySubmissions.length > 0) {
        badge.textContent = mySubmissions.length;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }

    if (mySubmissions.length === 0) {
      container.innerHTML = `
        <div class="bg-white rounded-3xl border border-slate-200 p-10 text-center">
          <div class="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
            <i class="ph-duotone ph-file-dashed text-3xl"></i>
          </div>
          <h3 class="text-base font-bold text-slate-800">Belum Ada Pengajuan Dispensasi</h3>
          <p class="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            Anda belum memiliki riwayat pengajuan dispensasi untuk NISM <strong>${this.state.currentUser.nism}</strong>. Silakan ajukan melalui Halaman 2.
          </p>
          <button onclick="app.showStudentPage('form')" class="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-madrasah-600 hover:bg-madrasah-700 text-white text-xs font-bold">
            <i class="ph-bold ph-plus"></i> Buat Pengajuan Baru
          </button>
        </div>
      `;
      return;
    }

    container.innerHTML = mySubmissions.map((item, idx) => {
      let statusBannerClass = 'bg-amber-50 border-amber-200 text-amber-900';
      let statusBadgeClass = 'bg-amber-500 text-white';
      let statusIcon = 'ph-hourglass-medium';
      let statusTitle = 'Menunggu Konfirmasi Guru';
      let statusDesc = 'Permohonan Anda telah masuk ke sistem dan menunggu tinjauan Guru Piket pada pukul 10:00 WIB.';

      if (item.status === 'APPROVED') {
        statusBannerClass = 'bg-emerald-50 border-emerald-200 text-emerald-950';
        statusBadgeClass = 'bg-emerald-600 text-white';
        statusIcon = 'ph-seal-check';
        statusTitle = 'Disetujui (Di-ACC)';
        statusDesc = `Dispensasi Anda telah disetujui oleh ${item.confirmedBy || 'Guru Piket'} pada ${item.confirmedAt || 'Sesi 10:00 WIB'}.`;
      } else if (item.status === 'REJECTED') {
        statusBannerClass = 'bg-rose-50 border-rose-200 text-rose-950';
        statusBadgeClass = 'bg-rose-600 text-white';
        statusIcon = 'ph-x-circle';
        statusTitle = 'Ditolak / Tidak Diizinkan';
        statusDesc = `Permohonan dispensasi tidak disetujui oleh ${item.confirmedBy || 'Guru Piket'}. Periksa catatan guru di bawah.`;
      }

      return `
        <div class="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
          <!-- Header Status -->
          <div class="p-5 border-b ${statusBannerClass} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex items-start gap-3">
              <div class="w-10 h-10 rounded-xl ${statusBadgeClass} flex items-center justify-center shrink-0">
                <i class="ph-fill ${statusIcon} text-xl"></i>
              </div>
              <div>
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wide ${statusBadgeClass}">
                    ${statusTitle}
                  </span>
                  ${idx === 0 ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/80 text-slate-700 border border-slate-200">Pengajuan Terbaru</span>' : ''}
                </div>
                <p class="text-xs mt-1.5 font-medium">${statusDesc}</p>
              </div>
            </div>
            <div class="text-[11px] font-mono opacity-80 shrink-0">
              Diajukan: ${item.submittedAtLabel}
            </div>
          </div>

          <!-- Body Detail -->
          <div class="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div class="space-y-2.5">
              <div>
                <span class="text-slate-400 block">Identitas Siswa</span>
                <strong class="text-slate-800 text-sm">${item.studentName}</strong>
                <span class="text-slate-600 block">NISM: ${item.nism} &bull; Kelas: ${item.studentClass}</span>
              </div>
              <div>
                <span class="text-slate-400 block">Kategori & Kepentingan</span>
                <span class="inline-block px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold mb-1">${item.category}</span>
                <p class="text-slate-800 font-medium leading-relaxed">${item.reason}</p>
              </div>
              ${item.competitionDateTime ? `
                <div class="bg-indigo-50 p-3 rounded-xl border border-indigo-100">
                  <span class="text-indigo-600 font-bold block">Jadwal Pelaksanaan Lomba</span>
                  <p class="text-indigo-950 font-semibold mt-0.5">${item.competitionDateTime.replace('T', ' Pukul ')} WIB</p>
                  ${item.competitionVenue ? `<p class="text-indigo-800">Lokasi: ${item.competitionVenue}</p>` : ''}
                </div>
              ` : ''}
            </div>

            <div class="space-y-2.5 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
              <div class="flex justify-between">
                <span class="text-slate-500">Tanggal Dispensasi:</span>
                <strong class="text-slate-900">${this.formatDisplayDate(item.dispensationDate)}</strong>
              </div>
              <div class="flex justify-between items-center gap-2">
                <span class="text-slate-500">Rentang Waktu:</span>
                <div class="flex items-center gap-2">
                  <strong class="text-slate-900">${item.startTime} – ${item.endTime} WIB</strong>
                  ${item.status === 'PENDING' ? `
                    <button type="button" onclick="app.openEditTimeModal('${item.id}')" class="px-2 py-0.5 rounded-lg bg-madrasah-100 hover:bg-madrasah-200 text-madrasah-800 text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer" title="Ubah jam mulai (07:00-10:00) atau jam selesai (12:00-15:00)">
                      <i class="ph-bold ph-pencil-simple"></i> Ubah Jam
                    </button>
                  ` : ''}
                </div>
              </div>
              ${item.timeUpdatedNote ? `
                <div class="text-[11px] text-sky-700 bg-sky-50 px-2.5 py-1.5 rounded-lg border border-sky-200/80">
                  <i class="ph-fill ph-clock-clockwise"></i> ${item.timeUpdatedNote}
                </div>
              ` : ''}
              <div class="flex justify-between">
                <span class="text-slate-500">Ketepatan Waktu:</span>
                <strong class="${item.isLateSubmission ? 'text-amber-700' : 'text-emerald-700'}">${item.submissionTimingStatus}</strong>
              </div>
              <div class="pt-2 border-t border-slate-200">
                <span class="text-slate-500 block">Koordinat Lokasi GPS:</span>
                <span class="font-mono text-[11px] text-slate-800">
                  ${item.location ? `${item.location.latitude}, ${item.location.longitude} (±${item.location.accuracy}m)` : 'Tidak tersedia'}
                </span>
              </div>
              ${item.teacherNote ? `
                <div class="pt-2 border-t border-slate-200">
                  <span class="text-slate-500 block">Catatan Guru Pengonfirmasi:</span>
                  <p class="font-semibold text-slate-900 mt-0.5">"${item.teacherNote}"</p>
                </div>
              ` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  openEditTimeModal(dispId) {
    const item = this.state.dispensations.find(d => d.id === dispId);
    if (!item) return;

    if (item.status !== 'PENDING') {
      this.showToast('Jam dispensasi hanya dapat diubah oleh siswa selama status masih Menunggu Konfirmasi.', 'warning');
      return;
    }

    document.getElementById('edit-time-disp-id').value = item.id;
    document.getElementById('modal-start-time').value = item.startTime;
    document.getElementById('modal-end-time').value = item.endTime;
    document.getElementById('edit-time-modal').classList.remove('hidden');
  }

  closeEditTimeModal() {
    document.getElementById('edit-time-modal').classList.add('hidden');
  }

  async saveStudentEditedTime(e) {
    e.preventDefault();
    const dispId = document.getElementById('edit-time-disp-id').value;
    const newStart = document.getElementById('modal-start-time').value;
    const newEnd = document.getElementById('modal-end-time').value;

    const check = this.validateDispensationTimeWindow(newStart, newEnd);
    if (!check.valid) {
      this.showToast(check.message, 'error');
      return;
    }

    const wib = this.getWibNow();
    const stamp = `${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;
    const updates = {
      startTime: newStart,
      endTime: newEnd,
      timeUpdatedNote: `Jam diperbarui oleh siswa menjadi ${newStart}–${newEnd} WIB (${stamp})`
    };

    if (this.state.isFirebaseConnected && this.state.db) {
      try {
        await updateDoc(doc(this.state.db, 'dispensations', dispId), updates);
      } catch (err) {
        console.error(err);
        this.showToast('Gagal memperbarui jam dispensasi ke Firestore.', 'error');
        return;
      }
    } else {
      const idx = this.state.dispensations.findIndex(d => d.id === dispId);
      if (idx !== -1) {
        this.state.dispensations[idx] = { ...this.state.dispensations[idx], ...updates };
        this.saveLocalDispensations();
      }
    }

    this.closeEditTimeModal();
    this.renderStudentStatusPage();
    this.showToast(`Jam dispensasi berhasil diubah menjadi ${newStart} – ${newEnd} WIB.`, 'success');
  }

  // =========================================================================
  // HALAMAN 2 & 3 GURU: DAFTAR KONFIRMASI & RIWAYAT 3 HARI TERAKHIR
  // =========================================================================
  enterTeacherPortal() {
    const u = this.state.currentUser;
    document.getElementById('view-login').classList.add('hidden');
    document.getElementById('view-student-form').classList.add('hidden');
    document.getElementById('view-student-status').classList.add('hidden');
    document.getElementById('view-teacher-dashboard').classList.remove('hidden');

    // Header badge
    const badge = document.getElementById('user-session-badge');
    badge.classList.remove('hidden');
    badge.classList.add('flex');
    document.getElementById('header-user-name').textContent = u.name;
    document.getElementById('header-user-role').textContent = u.role;

    this.showTeacherPage('queue');
  }

  showTeacherPage(tab) {
    const tabQueue = document.getElementById('tab-teacher-queue');
    const tabHistory = document.getElementById('tab-teacher-history');
    const pageQueue = document.getElementById('teacher-page-queue');
    const pageHistory = document.getElementById('teacher-page-history');

    if (tab === 'queue') {
      tabQueue.className = 'px-4 py-2.5 rounded-xl text-xs font-bold bg-slate-900 text-white flex items-center gap-2 transition-all';
      tabHistory.className = 'px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 flex items-center gap-2 transition-all';
      pageQueue.classList.remove('hidden');
      pageHistory.classList.add('hidden');
      this.renderTeacherQueue();
    } else {
      tabHistory.className = 'px-4 py-2.5 rounded-xl text-xs font-bold bg-slate-900 text-white flex items-center gap-2 transition-all';
      tabQueue.className = 'px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 flex items-center gap-2 transition-all';
      pageHistory.classList.remove('hidden');
      pageQueue.classList.add('hidden');
      this.renderTeacherHistory();
    }
  }

  renderTeacherQueue() {
    const listEl = document.getElementById('teacher-queue-list');
    const pendingCountEl = document.getElementById('teacher-pending-count');
    const filterVal = document.getElementById('teacher-queue-filter').value;

    const pendingTotal = this.state.dispensations.filter(d => d.status === 'PENDING').length;
    pendingCountEl.textContent = pendingTotal;

    let items = [...this.state.dispensations];
    if (filterVal !== 'ALL') {
      items = items.filter(d => d.status === filterVal);
    }

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="py-10 text-center text-xs text-slate-500">
          Tidak ada data pengajuan dispensasi pada filter ini.
        </div>
      `;
      return;
    }

    listEl.innerHTML = items.map(item => {
      const isSelected = this.state.selectedDispensationId === item.id;
      let badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">Menunggu (Sesi 10:00)</span>`;
      if (item.status === 'APPROVED') {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">Di-ACC</span>`;
      } else if (item.status === 'REJECTED') {
        badgeHtml = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800">Ditolak</span>`;
      }

      return `
        <div onclick="app.selectDispensationForReview('${item.id}')" class="p-4 rounded-2xl transition-all cursor-pointer my-1.5 border ${isSelected ? 'bg-madrasah-50/70 border-madrasah-500 shadow-xs' : 'bg-white border-transparent hover:bg-slate-50 hover:border-slate-200'}">
          <div class="flex items-start justify-between gap-3">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-bold text-sm text-slate-900">${item.studentName}</span>
                <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono text-[11px] font-semibold">${item.nism}</span>
                <span class="px-2 py-0.5 rounded-md bg-madrasah-100 text-madrasah-800 text-[11px] font-bold">${item.studentClass}</span>
              </div>
              <p class="text-xs text-slate-600 mt-1 line-clamp-1">${item.reason}</p>
              <div class="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-slate-500">
                <span class="flex items-center gap-1"><i class="ph-bold ph-calendar"></i> ${this.formatDisplayDate(item.dispensationDate)}</span>
                <span class="flex items-center gap-1"><i class="ph-bold ph-clock"></i> ${item.startTime}–${item.endTime} WIB</span>
                <span class="flex items-center gap-1 ${item.isLateSubmission ? 'text-amber-700 font-semibold' : 'text-emerald-700'}">
                  <i class="ph-fill ph-timer"></i> ${item.submissionTimingStatus}
                </span>
              </div>
            </div>
            <div class="shrink-0 text-right">
              ${badgeHtml}
              <span class="block text-[10px] text-slate-400 mt-1.5">Klik detail &rarr;</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Jika ada item terpilih, perbarui panel detailnya juga
    if (this.state.selectedDispensationId) {
      this.selectDispensationForReview(this.state.selectedDispensationId, false);
    }
  }

  selectDispensationForReview(id, rerenderList = true) {
    this.state.selectedDispensationId = id;
    if (rerenderList) {
      this.renderTeacherQueue();
    }

    const item = this.state.dispensations.find(d => d.id === id);
    const panel = document.getElementById('teacher-detail-panel');
    if (!item || !panel) return;

    const mapsUrl = item.location ? `https://www.google.com/maps?q=${item.location.latitude},${item.location.longitude}` : '#';

    panel.innerHTML = `
      <div class="space-y-5">
        <div class="border-b border-slate-100 pb-4 flex items-start justify-between gap-2">
          <div>
            <span class="text-[11px] font-bold uppercase tracking-wider text-madrasah-600">Detail Permohonan Siswa</span>
            <h3 class="text-lg font-bold text-slate-900 mt-0.5">${item.studentName}</h3>
            <p class="text-xs text-slate-500">NISM: <strong class="font-mono text-slate-800">${item.nism}</strong> &bull; Kelas: <strong class="text-slate-800">${item.studentClass}</strong></p>
          </div>
          <span class="px-2.5 py-1 rounded-xl text-xs font-bold ${item.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : item.status === 'REJECTED' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'}">
            ${item.status === 'APPROVED' ? 'Disetujui (ACC)' : item.status === 'REJECTED' ? 'Ditolak' : 'Menunggu 10:00 WIB'}
          </span>
        </div>

        <!-- Rincian Izin -->
        <div class="space-y-3 text-xs">
          <div class="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 space-y-2">
            <div class="flex justify-between">
              <span class="text-slate-500">Tanggal Dispensasi:</span>
              <strong class="text-slate-900">${this.formatDisplayDate(item.dispensationDate)}</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-slate-500">Rentang Jam Izin Saat Ini:</span>
              <strong class="text-slate-900">${item.startTime} – ${item.endTime} WIB</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-slate-500">Waktu Pengajuan:</span>
              <strong class="text-slate-800">${item.submittedAtLabel}</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-slate-500">Status Aturan Waktu:</span>
              <strong class="${item.isLateSubmission ? 'text-amber-700' : 'text-emerald-700'}">${item.submissionTimingStatus}</strong>
            </div>
          </div>

          <!-- Fungsi Ubah Jam Dispensasi oleh Guru -->
          <div class="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200/90 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-amber-950 flex items-center gap-1.5">
                <i class="ph-bold ph-clock-afternoon text-amber-700"></i> Ubah / Sesuaikan Jam Dispensasi
              </span>
              <span class="text-[10px] font-semibold text-amber-800">07:00–10:00 s.d. 12:00–15:00</span>
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label for="teacher-edit-start" class="block text-[10px] font-bold text-slate-600 mb-1">Jam Mulai (07:00–10:00)</label>
                <input 
                  type="time" 
                  id="teacher-edit-start" 
                  value="${item.startTime}" 
                  min="07:00" 
                  max="10:00"
                  class="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <div>
                <label for="teacher-edit-end" class="block text-[10px] font-bold text-slate-600 mb-1">Jam Selesai (12:00–15:00)</label>
                <input 
                  type="time" 
                  id="teacher-edit-end" 
                  value="${item.endTime}" 
                  min="12:00" 
                  max="15:00"
                  class="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>
            <button 
              type="button" 
              onclick="app.updateTimeByTeacher('${item.id}')" 
              class="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <i class="ph-bold ph-floppy-disk"></i>
              <span>Simpan Perubahan Jam Dispensasi</span>
            </button>
          </div>

          <div>
            <span class="text-slate-400 font-semibold block mb-1">Kategori & Kepentingan Dispensasi:</span>
            <span class="inline-block px-2 py-0.5 rounded-md bg-madrasah-100 text-madrasah-800 font-bold mb-1">${item.category}</span>
            <p class="text-slate-800 bg-slate-50 p-3 rounded-xl border border-slate-200/70 leading-relaxed">${item.reason}</p>
          </div>

          ${item.competitionDateTime ? `
            <div class="bg-indigo-50 p-3 rounded-xl border border-indigo-200">
              <span class="text-indigo-700 font-bold block">Jadwal Pelaksanaan Lomba:</span>
              <p class="text-indigo-950 font-semibold mt-0.5">${item.competitionDateTime.replace('T', ' Pukul ')} WIB</p>
              ${item.competitionVenue ? `<p class="text-indigo-800">Lokasi: ${item.competitionVenue}</p>` : ''}
            </div>
          ` : ''}

          <!-- Data Lokasi GPS -->
          <div class="bg-sky-50/70 p-3.5 rounded-2xl border border-sky-200/80">
            <div class="flex items-center justify-between mb-1">
              <span class="font-bold text-sky-900 flex items-center gap-1">
                <i class="ph-fill ph-map-pin text-sky-600"></i> Lokasi GPS Pengajuan
              </span>
              <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="text-sky-700 hover:underline font-bold">
                Lihat Peta &nearr;
              </a>
            </div>
            <p class="font-mono text-[11px] text-slate-700">
              Lat: ${item.location?.latitude ?? '-'}, Lng: ${item.location?.longitude ?? '-'} (±${item.location?.accuracy ?? 0}m)
            </p>
            <p class="text-[11px] text-slate-500 mt-0.5">${item.location?.source || ''} • ${item.location?.timestamp || ''}</p>
          </div>

          <!-- Catatan Guru -->
          <div>
            <label for="teacher-decision-note" class="block font-bold text-slate-700 mb-1">
              Catatan Konfirmasi (Opsional)
            </label>
            <textarea 
              id="teacher-decision-note" 
              rows="2" 
              placeholder="Contoh: ACC, harap menyerahkan surat tugas ke piket / Lengkapi tugas susulan..."
              class="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-madrasah-500"
            >${item.teacherNote || ''}</textarea>
          </div>
        </div>

        <!-- Dua Tombol Aksi Utama: Konfirmasi & Tidak -->
        <div class="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <button 
            type="button" 
            onclick="app.decideDispensation('${item.id}', 'REJECTED')" 
            class="py-3 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-600/20 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <i class="ph-bold ph-x-circle text-base"></i>
            <span>Tidak</span>
          </button>
          <button 
            type="button" 
            onclick="app.decideDispensation('${item.id}', 'APPROVED')" 
            class="py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <i class="ph-bold ph-check-circle text-base"></i>
            <span>Konfirmasi</span>
          </button>
        </div>
      </div>
    `;
  }

  async updateTimeByTeacher(id) {
    const startInput = document.getElementById('teacher-edit-start');
    const endInput = document.getElementById('teacher-edit-end');
    if (!startInput || !endInput) return;

    const newStart = startInput.value;
    const newEnd = endInput.value;
    const check = this.validateDispensationTimeWindow(newStart, newEnd);
    if (!check.valid) {
      this.showToast(check.message, 'error');
      return;
    }

    const wib = this.getWibNow();
    const stamp = `${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;
    const editorName = this.state.currentUser?.name || 'admin';

    const updates = {
      startTime: newStart,
      endTime: newEnd,
      timeUpdatedNote: `Jam disesuaikan oleh ${editorName} menjadi ${newStart}–${newEnd} WIB (${stamp})`
    };

    if (this.state.isFirebaseConnected && this.state.db) {
      try {
        await updateDoc(doc(this.state.db, 'dispensations', id), updates);
      } catch (err) {
        console.error(err);
        this.showToast('Gagal menyimpan perubahan jam ke Firestore.', 'error');
        return;
      }
    } else {
      const idx = this.state.dispensations.findIndex(d => d.id === id);
      if (idx !== -1) {
        this.state.dispensations[idx] = { ...this.state.dispensations[idx], ...updates };
        this.saveLocalDispensations();
      }
    }

    this.renderTeacherQueue();
    this.showToast(`Jam dispensasi siswa berhasil diubah menjadi ${newStart} – ${newEnd} WIB.`, 'success');
  }

  async decideDispensation(id, newStatus) {
    const noteInput = document.getElementById('teacher-decision-note');
    const teacherNote = noteInput ? noteInput.value.trim() : '';

    // Ikut simpan perubahan jam jika guru mengubah input jam sebelum menekan Konfirmasi/Tidak
    const startInput = document.getElementById('teacher-edit-start');
    const endInput = document.getElementById('teacher-edit-end');
    const currentItem = this.state.dispensations.find(d => d.id === id);
    let finalStart = currentItem?.startTime || '07:30';
    let finalEnd = currentItem?.endTime || '14:00';
    let timeUpdatedNote = currentItem?.timeUpdatedNote || '';

    if (startInput && endInput) {
      const check = this.validateDispensationTimeWindow(startInput.value, endInput.value);
      if (!check.valid) {
        this.showToast(check.message, 'error');
        return;
      }
      if (startInput.value !== finalStart || endInput.value !== finalEnd) {
        finalStart = startInput.value;
        finalEnd = endInput.value;
        const wibNow = this.getWibNow();
        const stampNow = `${String(wibNow.getHours()).padStart(2, '0')}:${String(wibNow.getMinutes()).padStart(2, '0')} WIB`;
        timeUpdatedNote = `Jam disesuaikan oleh ${this.state.currentUser?.name || 'admin'} menjadi ${finalStart}–${finalEnd} WIB (${stampNow})`;
      }
    }

    const wib = this.getWibNow();
    const confirmedAt = `${this.formatDisplayDate(this.getWibDateString(0))}, ${String(wib.getHours()).padStart(2, '0')}:${String(wib.getMinutes()).padStart(2, '0')} WIB`;
    const confirmedBy = this.state.currentUser?.name || 'admin';

    const updates = {
      startTime: finalStart,
      endTime: finalEnd,
      timeUpdatedNote,
      status: newStatus,
      teacherNote: teacherNote || (newStatus === 'APPROVED' ? 'Disetujui pada sesi konfirmasi.' : 'Tidak disetujui / ditolak oleh pengonfirmasi.'),
      confirmedBy,
      confirmedAt
    };

    if (this.state.isFirebaseConnected && this.state.db) {
      try {
        await updateDoc(doc(this.state.db, 'dispensations', id), updates);
      } catch (err) {
        console.error(err);
        this.showToast('Gagal memperbarui status di Firestore.', 'error');
        return;
      }
    } else {
      const idx = this.state.dispensations.findIndex(d => d.id === id);
      if (idx !== -1) {
        this.state.dispensations[idx] = { ...this.state.dispensations[idx], ...updates };
        this.saveLocalDispensations();
      }
    }

    this.renderTeacherQueue();
    const label = newStatus === 'APPROVED' ? 'Disetujui (Di-ACC)' : 'Ditolak (Tidak Diizinkan)';
    this.showToast(`Pengajuan siswa berhasil diperbarui: ${label}`, newStatus === 'APPROVED' ? 'success' : 'warning');
  }

  // =========================================================================
  // HALAMAN 3 GURU: RIWAYAT DISPENSASI 3 HARI TERAKHIR & FREKUENSI SISWA
  // =========================================================================
  resetHistoryFilter() {
    document.getElementById('history-search-input').value = '';
    document.getElementById('history-class-filter').value = '';
    document.getElementById('history-date-filter').value = '';
    this.renderTeacherHistory();
  }

  renderTeacherHistory() {
    // Rentang 3 hari terakhir (Hari ini, H-1, H-2)
    const d0 = this.getWibDateString(0);
    const d1 = this.getWibDateString(-1);
    const d2 = this.getWibDateString(-2);
    const allowedDates = [d0, d1, d2];

    const rangeLabel = document.getElementById('history-date-range-label');
    if (rangeLabel) {
      rangeLabel.textContent = `Periode Rolling 3 Hari Terakhir: ${this.formatDisplayDate(d2)} s.d. ${this.formatDisplayDate(d0)}`;
    }

    // Ambil semua pengajuan yang tanggal dispensasinya atau tanggal dibuatnya masuk 3 hari terakhir
    const last3DaysAll = this.state.dispensations.filter(item => {
      const createdDateWib = item.createdAt ? item.createdAt.slice(0, 10) : d0;
      return allowedDates.includes(item.dispensationDate) || allowedDates.includes(createdDateWib);
    });

    // Hitung frekuensi pengajuan per NISM dalam 3 hari terakhir
    const frequencyMap = {};
    last3DaysAll.forEach(item => {
      if (!frequencyMap[item.nism]) {
        frequencyMap[item.nism] = {
          nism: item.nism,
          studentName: item.studentName,
          studentClass: item.studentClass,
          count: 0,
          approvedCount: 0
        };
      }
      frequencyMap[item.nism].count += 1;
      if (item.status === 'APPROVED') frequencyMap[item.nism].approvedCount += 1;
    });

    // Terapkan filter pencarian, kelas, & tanggal spesifik
    const searchQuery = (document.getElementById('history-search-input')?.value || '').toLowerCase().trim();
    const classFilter = document.getElementById('history-class-filter')?.value || '';
    const specificDate = document.getElementById('history-date-filter')?.value || '';

    const filteredItems = last3DaysAll.filter(item => {
      const matchSearch = !searchQuery ||
        item.studentName.toLowerCase().includes(searchQuery) ||
        item.nism.includes(searchQuery) ||
        item.studentClass.toLowerCase().includes(searchQuery) ||
        item.reason.toLowerCase().includes(searchQuery);
      const matchClass = !classFilter || item.studentClass === classFilter;
      const matchDate = !specificDate || item.dispensationDate === specificDate;
      return matchSearch && matchClass && matchDate;
    });

    // Render Kartu Rekap Frekuensi Per Siswa
    const freqGrid = document.getElementById('frequency-cards-grid');
    const freqList = Object.values(frequencyMap)
      .filter(s => {
        const matchSearch = !searchQuery || s.studentName.toLowerCase().includes(searchQuery) || s.nism.includes(searchQuery) || s.studentClass.toLowerCase().includes(searchQuery);
        const matchClass = !classFilter || s.studentClass === classFilter;
        return matchSearch && matchClass;
      })
      .sort((a, b) => b.count - a.count);

    if (freqList.length === 0) {
      freqGrid.innerHTML = `<div class="col-span-full text-xs text-slate-500 py-3">Belum ada data frekuensi siswa dalam 3 hari terakhir.</div>`;
    } else {
      freqGrid.innerHTML = freqList.map(s => {
        const isHighFreq = s.count >= 2;
        return `
          <div class="p-4 rounded-2xl border ${isHighFreq ? 'bg-amber-50/70 border-amber-200' : 'bg-slate-50 border-slate-200/80'} flex items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="text-xs font-bold text-slate-900 truncate">${s.studentName}</p>
              <p class="text-[11px] text-slate-500 font-mono">${s.nism} &bull; ${s.studentClass}</p>
              <p class="text-[10px] text-slate-500 mt-1">Disetujui: ${s.approvedCount}x</p>
            </div>
            <div class="text-right shrink-0">
              <span class="inline-flex items-center justify-center px-2.5 py-1 rounded-xl text-xs font-extrabold ${isHighFreq ? 'bg-amber-500 text-white' : 'bg-madrasah-600 text-white'}">
                ${s.count}x Izin
              </span>
              <span class="block text-[10px] text-slate-500 mt-1">3 Hari Ini</span>
            </div>
          </div>
        `;
      }).join('');
    }

    // Render Tabel Log 3 Hari Terakhir
    const tbody = document.getElementById('history-table-body');
    if (filteredItems.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="py-8 text-center text-slate-500">
            Tidak ditemukan riwayat dispensasi yang sesuai filter pada periode 3 hari terakhir.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filteredItems.map(item => {
      const totalFreq = frequencyMap[item.nism]?.count || 1;
      let statusPill = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">Menunggu</span>`;
      if (item.status === 'APPROVED') {
        statusPill = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">Disetujui (ACC)</span>`;
      } else if (item.status === 'REJECTED') {
        statusPill = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800">Ditolak</span>`;
      }

      return `
        <tr class="hover:bg-slate-50/80 transition-colors">
          <td class="py-3.5 px-4 whitespace-nowrap">
            <strong class="text-slate-900 block">${this.formatDisplayDate(item.dispensationDate)}</strong>
            <span class="text-[11px] text-slate-500">${item.startTime} – ${item.endTime} WIB</span>
          </td>
          <td class="py-3.5 px-4">
            <strong class="text-slate-900 block">${item.studentName}</strong>
            <span class="font-mono text-[11px] text-slate-500">NISM: ${item.nism}</span>
          </td>
          <td class="py-3.5 px-4 whitespace-nowrap">
            <span class="px-2 py-0.5 rounded-md bg-slate-100 font-bold text-slate-700">${item.studentClass}</span>
          </td>
          <td class="py-3.5 px-4 max-w-xs">
            <span class="text-[11px] font-bold text-madrasah-700 block">${item.category}</span>
            <p class="text-slate-700 line-clamp-2">${item.reason}</p>
          </td>
          <td class="py-3.5 px-4 whitespace-nowrap">
            <span class="px-2.5 py-1 rounded-lg text-[11px] font-bold ${totalFreq >= 2 ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}">
              ${totalFreq} kali / 3 hari
            </span>
          </td>
          <td class="py-3.5 px-4 whitespace-nowrap">
            ${statusPill}
            ${item.confirmedBy ? `<span class="block text-[10px] text-slate-400 mt-0.5">Oleh: ${item.confirmedBy}</span>` : ''}
          </td>
        </tr>
      `;
    }).join('');
  }

  refreshCurrentView() {
    if (this.state.role === 'student') {
      this.renderStudentStatusPage();
    } else if (this.state.role === 'teacher') {
      this.renderTeacherQueue();
      this.renderTeacherHistory();
    }
  }

  // =========================================================================
  // MODAL KONFIGURASI FIREBASE & TOAST NOTIFICATION
  // =========================================================================
  openDbModal() {
    const modal = document.getElementById('db-config-modal');
    const input = document.getElementById('firebase-config-input');
    input.value = localStorage.getItem(this.STORAGE_KEYS.FIREBASE_CFG) || '';
    modal.classList.remove('hidden');
  }

  closeDbModal() {
    document.getElementById('db-config-modal').classList.add('hidden');
  }

  async saveFirebaseConfig() {
    const raw = document.getElementById('firebase-config-input').value.trim();
    if (!raw) {
      localStorage.removeItem(this.STORAGE_KEYS.FIREBASE_CFG);
      this.closeDbModal();
      this.fallbackToLocalMode();
      this.refreshCurrentView();
      this.showToast('Beralih ke Mode Demo Real-Time (Penyimpanan Lokal).', 'info');
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      if (!parsed.apiKey || !parsed.projectId) {
        throw new Error('apiKey dan projectId wajib ada.');
      }
      localStorage.setItem(this.STORAGE_KEYS.FIREBASE_CFG, JSON.stringify(parsed));
      this.closeDbModal();
      this.showToast('Konfigurasi Firebase disimpan. Menghubungkan ke Firestore...', 'success');
      await this.initDatabase();
      this.refreshCurrentView();
    } catch (err) {
      this.showToast('Format JSON Firebase Config tidak valid: ' + err.message, 'error');
    }
  }

  resetDemoData() {
    const seeds = this.generateDummyDispensations();
    localStorage.setItem(this.STORAGE_KEYS.DISPENSATIONS, JSON.stringify(seeds));
    if (!this.state.isFirebaseConnected) {
      this.loadLocalDispensations();
      this.refreshCurrentView();
    }
    this.closeDbModal();
    this.showToast('Data demo awal berhasil dipulihkan.', 'success');
  }

  showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const styles = {
      success: 'bg-emerald-900 text-white border-emerald-700',
      error: 'bg-rose-900 text-white border-rose-700',
      warning: 'bg-amber-900 text-white border-amber-700',
      info: 'bg-slate-900 text-white border-slate-700'
    };
    const icons = {
      success: 'ph-check-circle text-emerald-400',
      error: 'ph-x-circle text-rose-400',
      warning: 'ph-warning text-amber-400',
      info: 'ph-info text-sky-400'
    };

    const toast = document.createElement('div');
    toast.className = `pointer-events-auto flex items-start gap-2.5 p-3.5 rounded-2xl border shadow-xl text-xs font-medium transition-all transform translate-y-0 opacity-100 ${styles[type] || styles.info}`;
    toast.innerHTML = `
      <i class="ph-fill ${icons[type] || icons.info} text-lg shrink-0 mt-0.5"></i>
      <span class="leading-relaxed">${message}</span>
    `;

    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-8px)';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }
}

// Inisialisasi global saat halaman dimuat
window.app = new DispensasiApp();