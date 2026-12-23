package com.nyx.assistant;

import android.content.Context;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.ReadRecordsResponse;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.*;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.units.Mass;
import android.os.OutcomeReceiver;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Reads SnapCalorie's meals and the watch (FitCloudPro) out of Health Connect. Call off the main thread. */
final class Health {
    private static final String FOOD = "com.snapcalorie.alpha002", WATCH = "com.topstep.fitcloudpro";

    /** Null if the food log can't be read; missing watch data is just left out. */
    static JSONObject report(Context c) {
        try {
            Instant now = Instant.now(), midnight = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant();
            List<NutritionRecord> food = read(c, NutritionRecord.class, FOOD, now.minus(Duration.ofHours(36)), now.plus(Duration.ofHours(12)));
            if (food == null) return null;
            JSONArray times = new JSONArray(), meals = new JSONArray();
            for (NutritionRecord n : food) {
                times.put(n.getStartTime().toEpochMilli());
                JSONObject m = new JSONObject().put("t", n.getStartTime().toEpochMilli()).put("name", n.getMealName() == null ? "" : n.getMealName());
                if (n.getEnergy() != null) m.put("kcal", n.getEnergy().getInCalories() / 1000);
                put(m, "protein", n.getProtein(), 1);
                put(m, "carbs", n.getTotalCarbohydrate(), 1);
                put(m, "fat", n.getTotalFat(), 1);
                put(m, "satFat", n.getSaturatedFat(), 1);
                put(m, "fiber", n.getDietaryFiber(), 1);
                put(m, "sugar", n.getSugar(), 1);
                put(m, "sodium", n.getSodium(), 1e3);
                put(m, "potassium", n.getPotassium(), 1e3);
                put(m, "calcium", n.getCalcium(), 1e3);
                put(m, "iron", n.getIron(), 1e3);
                put(m, "vitaminD", n.getVitaminD(), 1e6);
                meals.put(m);
            }

            JSONObject watch = new JSONObject();
            long steps = 0;
            double kcal = 0, meters = 0, bpm = 0, low = 999, high = 0;
            int beats = 0;
            for (StepsRecord r : today(c, StepsRecord.class, midnight)) steps += r.getCount();
            for (ActiveCaloriesBurnedRecord r : today(c, ActiveCaloriesBurnedRecord.class, midnight)) kcal += r.getEnergy().getInCalories() / 1000;
            for (DistanceRecord r : today(c, DistanceRecord.class, midnight)) meters += r.getDistance().getInMeters();
            for (HeartRateRecord r : today(c, HeartRateRecord.class, midnight))
                for (HeartRateRecord.HeartRateSample s : r.getSamples()) {
                    long v = s.getBeatsPerMinute();
                    bpm += v; beats++; low = Math.min(low, v); high = Math.max(high, v);
                }
            List<OxygenSaturationRecord> oxygen = today(c, OxygenSaturationRecord.class, midnight);
            watch.put("steps", steps).put("activeKcal", kcal).put("km", meters / 1000);
            if (beats > 0) watch.put("hrAvg", bpm / beats).put("hrMin", low).put("hrMax", high);
            if (!oxygen.isEmpty()) watch.put("spo2", oxygen.get(oxygen.size() - 1).getPercentage().getValue());

            JSONArray sleep = new JSONArray();
            List<SleepSessionRecord> nights = read(c, SleepSessionRecord.class, WATCH, now.minus(Duration.ofDays(7)), now);
            if (nights != null) for (SleepSessionRecord r : nights) {
                JSONArray stages = new JSONArray();
                for (SleepSessionRecord.Stage s : r.getStages())
                    stages.put(new JSONObject().put("s", s.getType()).put("a", s.getStartTime().toEpochMilli()).put("b", s.getEndTime().toEpochMilli()));
                sleep.put(new JSONObject().put("start", r.getStartTime().toEpochMilli()).put("end", r.getEndTime().toEpochMilli()).put("stages", stages));
            }
            Log.i("Nyx", "health: " + meals.length() + " food entries; watch " + (steps > 0 ? "steps " : "") + (beats > 0 ? "heart " : "") + sleep.length() + " nights");
            return new JSONObject().put("times", times).put("meals", meals).put("watch", watch).put("sleep", sleep);
        } catch (JSONException e) {
            Log.w("Nyx", "health report: " + e.getMessage());
            return null;
        }
    }

    private static void put(JSONObject m, String name, Mass v, double scale) throws JSONException {
        if (v != null) m.put(name, v.getInGrams() * scale);
    }

    private static <T extends Record> List<T> today(Context c, Class<T> type, Instant midnight) {
        List<T> found = read(c, type, WATCH, midnight, Instant.now());
        return found == null ? new ArrayList<>() : found;
    }

    private static <T extends Record> List<T> read(Context c, Class<T> type, String app, Instant from, Instant to) {
        CountDownLatch done = new CountDownLatch(1);
        List<T> out = new ArrayList<>();
        boolean[] ok = {false};
        try {
            ReadRecordsRequestUsingFilters<T> what = new ReadRecordsRequestUsingFilters.Builder<>(type)
                    .setTimeRangeFilter(new TimeInstantRangeFilter.Builder().setStartTime(from).setEndTime(to).build())
                    .addDataOrigins(new DataOrigin.Builder().setPackageName(app).build())
                    .setPageSize(5000)
                    .build();
            c.getSystemService(HealthConnectManager.class).readRecords(what, Runnable::run,
                    new OutcomeReceiver<ReadRecordsResponse<T>, HealthConnectException>() {
                        @Override public void onResult(ReadRecordsResponse<T> found) { out.addAll(found.getRecords()); ok[0] = true; done.countDown(); }
                        @Override public void onError(HealthConnectException e) { Log.w("Nyx", "cannot read " + type.getSimpleName() + ": " + e.getMessage()); done.countDown(); }
                    });
            if (!done.await(15, TimeUnit.SECONDS)) return null;
        } catch (InterruptedException e) {
            return null;
        } catch (RuntimeException e) {
            Log.w("Nyx", "cannot read " + type.getSimpleName() + ": " + e.getMessage());
            return null;
        }
        return ok[0] ? out : null;
    }
}
