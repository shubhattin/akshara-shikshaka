'use client';

import { motion } from 'framer-motion';
import { Card } from '~/components/ui/card';
import { Link } from '@tanstack/react-router';
import { FaBookOpen, FaVolumeUp, FaPencilAlt } from 'react-icons/fa';
import { MdRecordVoiceOver, MdDraw } from 'react-icons/md';
import { BsStars } from 'react-icons/bs';
import { cn } from '~/lib/utils';
import { buttonVariants } from '~/components/ui/button';
import { IoLanguage } from 'react-icons/io5';

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1,
      delayChildren: 0.1
    }
  }
};

const itemVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0
  }
};

/** Decorative Indic glyphs — mid + edges; limited set on small screens. */
const floatingChars = [
  // Mobile+: mid-field so the hero isn't empty in the center
  {
    char: 'अ',
    className:
      'top-4 left-[18%] text-3xl opacity-[0.18] sm:top-8 sm:left-[12%] sm:text-4xl sm:opacity-20',
    duration: 3,
    delay: 0
  },
  {
    char: 'క',
    className:
      'top-6 right-[16%] text-3xl opacity-[0.18] sm:top-10 sm:right-[12%] sm:text-4xl sm:opacity-20',
    duration: 3.2,
    delay: 0.6
  },
  {
    char: 'ॐ',
    className:
      'top-[42%] left-1/2 -translate-x-1/2 text-4xl opacity-[0.12] sm:top-[38%] sm:text-5xl sm:opacity-[0.14]',
    duration: 3.5,
    delay: 1.2
  },
  {
    char: 'ಅ',
    className:
      'bottom-8 left-[22%] text-3xl opacity-[0.16] sm:bottom-12 sm:left-[18%] sm:text-4xl sm:opacity-20',
    duration: 2.9,
    delay: 0.9
  },
  {
    char: 'അ',
    className:
      'right-[20%] bottom-6 text-3xl opacity-[0.16] sm:right-[16%] sm:bottom-10 sm:text-4xl sm:opacity-20',
    duration: 3.1,
    delay: 0.3
  },
  // sm+: fill the mid band beside the copy
  {
    char: 'অ',
    className: 'top-[30%] left-[8%] hidden text-4xl opacity-[0.16] sm:block md:left-[14%]',
    duration: 3.3,
    delay: 1.4
  },
  {
    char: 'அ',
    className: 'top-[32%] right-[8%] hidden text-4xl opacity-[0.16] sm:block md:right-[14%]',
    duration: 2.7,
    delay: 1.7
  },
  {
    char: 'श',
    className: 'top-[58%] left-[28%] hidden -translate-x-1/2 text-4xl opacity-[0.12] sm:block',
    duration: 2.6,
    delay: 2.0
  },
  {
    char: 'க',
    className: 'top-[55%] right-[26%] hidden text-4xl opacity-[0.12] sm:block',
    duration: 2.8,
    delay: 0.5
  },
  // md+: more around the content column
  {
    char: 'ଅ',
    className: 'top-[22%] left-[32%] hidden text-4xl opacity-[0.14] md:block',
    duration: 3,
    delay: 2.2
  },
  {
    char: 'અ',
    className: 'top-[24%] right-[30%] hidden text-4xl opacity-[0.14] md:block',
    duration: 2.8,
    delay: 1.1
  },
  {
    char: 'ਅ',
    className: 'bottom-[22%] left-[36%] hidden text-5xl opacity-[0.11] md:block',
    duration: 3.4,
    delay: 1.8
  },
  // lg+: outer edges + extras
  {
    char: 'क',
    className: 'top-16 left-6 hidden text-4xl opacity-[0.16] lg:block',
    duration: 3.1,
    delay: 0.8
  },
  {
    char: 'మ',
    className: 'top-20 right-8 hidden text-4xl opacity-[0.16] lg:block',
    duration: 2.9,
    delay: 2.4
  },
  {
    char: 'സ',
    className: 'bottom-20 left-10 hidden text-4xl opacity-[0.14] lg:block',
    duration: 3.2,
    delay: 1.5
  },
  {
    char: 'ஸ',
    className: 'right-10 bottom-24 hidden text-4xl opacity-[0.14] lg:block',
    duration: 2.7,
    delay: 2.6
  }
] as const;

export default function Home() {
  const StartLearningButton = (
    <Link
      to="/learn"
      className={cn(
        buttonVariants({ size: 'lg' }),
        'bg-linear-to-r from-amber-500 to-orange-500 text-lg font-semibold text-white shadow-lg shadow-orange-500/25 hover:from-amber-600 hover:to-orange-600 hover:shadow-xl hover:shadow-orange-500/35'
      )}
    >
      <FaBookOpen className="mr-2" />
      Start Learning
    </Link>
  );

  return (
    <div className="relative min-h-screen overflow-hidden">
      {/* Light-mode ambient sunlit wash across the landing page */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(ellipse_75%_50%_at_50%_0%,rgba(251,191,36,0.20),transparent_62%),radial-gradient(ellipse_55%_45%_at_12%_65%,rgba(249,115,22,0.11),transparent_58%),radial-gradient(ellipse_55%_50%_at_88%_70%,rgba(99,102,241,0.12),transparent_60%),linear-gradient(180deg,#fffbeb_0%,#fff7ed_38%,#f8faff_100%)] dark:hidden"
      />

      {/* Hero Section */}
      <section className="relative px-4 py-16 md:py-20">
        <div className="pointer-events-none absolute inset-0 select-none" aria-hidden>
          {floatingChars.map(({ char, className, duration, delay }) => (
            <motion.div
              key={`${char}-${className}`}
              animate={{ y: [-6, 6, -6] }}
              transition={{ duration, repeat: Infinity, ease: 'easeInOut', delay }}
              className={cn('absolute text-amber-600/85 dark:text-amber-200/70', className)}
            >
              {char}
            </motion.div>
          ))}
        </div>

        <div className="relative z-10 mx-auto max-w-6xl">
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8 }}
            className="text-center"
          >
            <motion.div
              animate={{ scale: [1, 1.05, 1] }}
              transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
              className="mb-5 inline-block"
            >
              <BsStars className="mx-auto text-5xl text-amber-500 md:text-6xl" />
            </motion.div>

            <h1 className="mb-5 bg-linear-to-r from-amber-600 via-orange-500 to-rose-500 bg-clip-text text-4xl font-bold text-transparent md:text-5xl lg:text-6xl">
              Learn Sanskrit in any Script, from Scratch
            </h1>

            <p className="mx-auto mb-6 max-w-2xl text-base text-slate-600 md:text-lg dark:text-slate-300">
              Master{' '}
              <span className="font-semibold text-amber-600 dark:text-amber-400">Sanskrit</span> and
              Indian scripts simultaneously, from scratch, through an immersive, hands-on
              experience. Write, practice, and perfect your skills in{' '}
              <span className="font-semibold text-orange-600 dark:text-orange-400">
                Devanagari, Telugu, Kannada, Malayalam
              </span>
              , and more—with guided gestures, authentic pronunciations, and real-time feedback.
            </p>

            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: 0.5, duration: 0.5 }}
              className="flex flex-wrap justify-center gap-4"
            >
              {StartLearningButton}
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Features Section */}
      <section className="rounded-3xl bg-linear-to-b from-amber-50/75 via-indigo-50/45 to-sky-50/55 px-4 py-12 md:py-16 dark:rounded-none dark:from-slate-900 dark:via-slate-900 dark:to-slate-800">
        <div className="mx-auto max-w-6xl">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className="mb-12 text-center"
          >
            <h2 className="mb-4 text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
              Immersive Learning Features
            </h2>
            <p className="mx-auto max-w-2xl text-slate-600 dark:text-slate-300">
              Everything you need to confidently learn, practice, and master multiple scripts
            </p>
          </motion.div>

          <motion.div
            variants={containerVariants}
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            className="grid gap-6 md:grid-cols-2 lg:grid-cols-3"
          >
            {/* Feature Card 1 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-emerald-200/80 bg-linear-to-br from-white via-white to-emerald-50/75 p-6 shadow-sm shadow-emerald-950/5 transition-all hover:border-emerald-400 hover:shadow-xl hover:shadow-emerald-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-emerald-400 to-teal-500 text-white shadow-lg shadow-emerald-500/25">
                  <MdDraw className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  Learn by Drawing
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Practice writing letters and words with guided hand gestures. Get instant feedback
                  on stroke order and form.
                </p>
              </Card>
            </motion.div>

            {/* Feature Card 2 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-rose-200/80 bg-linear-to-br from-white via-white to-rose-50/75 p-6 shadow-sm shadow-rose-950/5 transition-all hover:border-rose-400 hover:shadow-xl hover:shadow-rose-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-rose-400 to-pink-500 text-white shadow-lg shadow-rose-500/25">
                  <MdRecordVoiceOver className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  Learn How to Say It
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Hear native pronunciations for individual letters (varnas) and complete words.
                  Perfect your accent naturally.
                </p>
              </Card>
            </motion.div>

            {/* Feature Card 3 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-amber-200/80 bg-linear-to-br from-white via-white to-amber-50/75 p-6 shadow-sm shadow-amber-950/5 transition-all hover:border-amber-400 hover:shadow-xl hover:shadow-amber-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-amber-400 to-yellow-500 text-white shadow-lg shadow-amber-500/25">
                  <IoLanguage className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  One Language, Many Ways
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Learn Sanskrit in Devanagari, Telugu, Kannada, Malayalam, Tamil, and more. Switch
                  between scripts effortlessly.
                </p>
              </Card>
            </motion.div>

            {/* Feature Card 4 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-indigo-200/80 bg-linear-to-br from-white via-white to-indigo-50/75 p-6 shadow-sm shadow-indigo-950/5 transition-all hover:border-purple-400 hover:shadow-xl hover:shadow-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-purple-400 to-indigo-500 text-white shadow-lg shadow-indigo-500/25">
                  <FaBookOpen className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  Guided Learning Path
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Follow a progressive curriculum that takes you from basics to proficiency at your
                  own pace.
                </p>
              </Card>
            </motion.div>

            {/* Feature Card 5 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-sky-200/80 bg-linear-to-br from-white via-white to-sky-50/75 p-6 shadow-sm shadow-sky-950/5 transition-all hover:border-cyan-400 hover:shadow-xl hover:shadow-sky-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-cyan-400 to-blue-500 text-white shadow-lg shadow-sky-500/25">
                  <FaVolumeUp className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  Sound Learning
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  High-quality audio guides you through proper pronunciation, intonation, and
                  natural speech patterns.
                </p>
              </Card>
            </motion.div>

            {/* Feature Card 6 */}
            <motion.div variants={itemVariants} transition={{ duration: 0.5 }}>
              <Card className="group h-full border-2 border-orange-200/80 bg-linear-to-br from-white via-white to-orange-50/75 p-6 shadow-sm shadow-orange-950/5 transition-all hover:border-orange-400 hover:shadow-xl hover:shadow-orange-500/15 dark:border-slate-700 dark:bg-slate-800 dark:bg-none">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-linear-to-br from-orange-400 to-red-500 text-white shadow-lg shadow-orange-500/25">
                  <FaPencilAlt className="text-2xl" />
                </div>
                <h3 className="mb-3 text-xl font-semibold text-slate-800 dark:text-slate-100">
                  Hands-On Practice
                </h3>
                <p className="text-slate-600 dark:text-slate-300">
                  Practice with real-time feedback. Draw letters, check your work, and improve
                  instantly.
                </p>
              </Card>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Script Showcase Section */}
      <section className="px-4 py-16 md:py-24">
        <div className="mx-auto max-w-6xl">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className="mb-12 text-center"
          >
            <h2 className="mb-4 text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
              Sanskrit in Multiple Scripts
            </h2>
            <p className="mx-auto max-w-2xl text-slate-600 dark:text-slate-300">
              See how the same Sanskrit text looks beautifully written in different Indian scripts.
              Learn the script that matters to you.
            </p>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            whileInView={{ opacity: 1, scale: 1 }}
            viewport={{ once: true }}
            transition={{ duration: 0.8 }}
            className="overflow-hidden rounded-2xl border-2 border-amber-200/90 bg-linear-to-br from-amber-50/90 via-orange-50/75 to-rose-50/85 p-8 shadow-xl shadow-amber-900/10 md:p-12 dark:border-slate-700 dark:from-slate-800 dark:via-slate-800 dark:to-slate-900 dark:shadow-2xl"
          >
            <div className="grid gap-8 md:grid-cols-2">
              <motion.div
                whileHover={{ scale: 1.05 }}
                transition={{ type: 'spring', stiffness: 300 }}
                className="rounded-xl border border-amber-200/80 bg-white/95 p-6 shadow-md shadow-amber-900/6 dark:border-slate-700/80 dark:bg-slate-800 dark:shadow-lg"
              >
                <h3 className="mb-2 text-sm font-semibold tracking-wide text-amber-600 uppercase dark:text-amber-400">
                  Devanagari
                </h3>
                <p className="text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
                  संस्कृतम्
                </p>
              </motion.div>

              <motion.div
                whileHover={{ scale: 1.05 }}
                transition={{ type: 'spring', stiffness: 300 }}
                className="rounded-xl border border-orange-200/80 bg-white/95 p-6 shadow-md shadow-orange-900/6 dark:border-slate-700/80 dark:bg-slate-800 dark:shadow-lg"
              >
                <h3 className="mb-2 text-sm font-semibold tracking-wide text-orange-600 uppercase dark:text-orange-400">
                  Telugu
                </h3>
                <p className="text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
                  సంస్కృతం
                </p>
              </motion.div>

              <motion.div
                whileHover={{ scale: 1.05 }}
                transition={{ type: 'spring', stiffness: 300 }}
                className="rounded-xl border border-rose-200/80 bg-white/95 p-6 shadow-md shadow-rose-900/6 dark:border-slate-700/80 dark:bg-slate-800 dark:shadow-lg"
              >
                <h3 className="mb-2 text-sm font-semibold tracking-wide text-rose-600 uppercase dark:text-rose-400">
                  Kannada
                </h3>
                <p className="text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
                  ಸಂಸ್ಕೃತಂ
                </p>
              </motion.div>

              <motion.div
                whileHover={{ scale: 1.05 }}
                transition={{ type: 'spring', stiffness: 300 }}
                className="rounded-xl border border-emerald-200/80 bg-white/95 p-6 shadow-md shadow-emerald-900/6 dark:border-slate-700/80 dark:bg-slate-800 dark:shadow-lg"
              >
                <h3 className="mb-2 text-sm font-semibold tracking-wide text-emerald-600 uppercase dark:text-emerald-400">
                  Malayalam
                </h3>
                <p className="text-3xl font-bold text-slate-800 md:text-4xl dark:text-slate-100">
                  സംസ്കൃതം
                </p>
              </motion.div>
            </div>

            <motion.div
              initial={{ opacity: 0 }}
              whileInView={{ opacity: 1 }}
              viewport={{ once: true }}
              transition={{ delay: 0.3 }}
              className="mt-8 text-center"
            >
              <p className="text-slate-600 dark:text-slate-300">
                ...and many more scripts including Tamil, Bengali, Gujarati, Odia, and more!
              </p>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="rounded-3xl bg-linear-to-r from-amber-500 via-orange-500 to-rose-500 px-4 py-16 shadow-xl shadow-orange-500/20 md:py-20 dark:rounded-none dark:shadow-none">
        <div className="mx-auto max-w-4xl text-center">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
          >
            <h2 className="mb-6 text-3xl font-bold text-white md:text-4xl">
              Start Your Script Learning Journey Today
            </h2>
            <p className="mb-8 text-lg text-white/90 md:text-xl">
              Learn Sanskrit and Indian scripts in an interactive, engaging way designed for modern
              learners
            </p>
            <motion.div whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}>
              <Link
                to="/learn"
                className={cn(
                  buttonVariants({ size: 'lg' }),
                  'bg-white text-lg font-semibold text-orange-600 shadow-xl hover:bg-slate-50'
                )}
              >
                <FaBookOpen className="mr-2" />
                Get Started Now
              </Link>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Footer Section */}
      <section className="mt-8 rounded-2xl border border-amber-200/60 bg-linear-to-r from-amber-50/75 via-white/80 to-indigo-50/75 px-4 py-10 dark:mt-0 dark:rounded-none dark:border-none dark:bg-slate-900 dark:bg-none dark:py-12">
        <div className="mx-auto max-w-6xl text-center">
          <motion.div
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
          >
            <p className="text-slate-600 dark:text-slate-400">
              Making Sanskrit and Indian scripts accessible to everyone through immersive,
              interactive learning
            </p>
          </motion.div>
        </div>
      </section>
    </div>
  );
}
