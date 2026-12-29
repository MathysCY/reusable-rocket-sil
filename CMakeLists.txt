cmake_minimum_required(VERSION 3.22)
project(reusable_rocket_sil VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
set(CMAKE_POLICY_VERSION_MINIMUM 3.5)

find_package(Threads REQUIRED)

set(TP_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party")

# 1. Eigen3 3.4.1 (header-only)
add_library(eigen3_headers INTERFACE)
target_include_directories(eigen3_headers INTERFACE "${TP_DIR}/eigen")

# 2. nlohmann/json v3.11.3 (header-only include)
add_library(nlohmann_json_headers INTERFACE)
target_include_directories(nlohmann_json_headers INTERFACE "${TP_DIR}/json/include")

# 3. ECOS v2.0.9 (Embedded Conic Solver for Lossless Convexification SOCP)
set(ECOS_DIR "${TP_DIR}/ecos")
add_library(ecos STATIC
    "${ECOS_DIR}/src/cone.c"
    "${ECOS_DIR}/src/ctrlc.c"
    "${ECOS_DIR}/src/ecos.c"
    "${ECOS_DIR}/src/equil.c"
    "${ECOS_DIR}/src/expcone.c"
    "${ECOS_DIR}/src/kkt.c"
    "${ECOS_DIR}/src/preproc.c"
    "${ECOS_DIR}/src/spla.c"
    "${ECOS_DIR}/src/splamm.c"
    "${ECOS_DIR}/src/timer.c"
    "${ECOS_DIR}/src/wright_omega.c"
    "${ECOS_DIR}/external/amd/src/amd_1.c"
    "${ECOS_DIR}/external/amd/src/amd_2.c"
    "${ECOS_DIR}/external/amd/src/amd_aat.c"
    "${ECOS_DIR}/external/amd/src/amd_control.c"
    "${ECOS_DIR}/external/amd/src/amd_defaults.c"
    "${ECOS_DIR}/external/amd/src/amd_dump.c"
    "${ECOS_DIR}/external/amd/src/amd_global.c"
    "${ECOS_DIR}/external/amd/src/amd_info.c"
    "${ECOS_DIR}/external/amd/src/amd_order.c"
    "${ECOS_DIR}/external/amd/src/amd_post_tree.c"
    "${ECOS_DIR}/external/amd/src/amd_postorder.c"
    "${ECOS_DIR}/external/amd/src/amd_preprocess.c"
    "${ECOS_DIR}/external/amd/src/amd_valid.c"
    "${ECOS_DIR}/external/ldl/src/ldl.c"
)
target_include_directories(ecos PUBLIC
    "${ECOS_DIR}/include"
    "${ECOS_DIR}/external/SuiteSparse_config"
    "${ECOS_DIR}/external/amd/include"
    "${ECOS_DIR}/external/ldl/include"
)
target_compile_definitions(ecos PUBLIC DCTRLC=0 LDL_LONG DLONG)
if(UNIX AND NOT APPLE)
    target_compile_definitions(ecos PRIVATE _POSIX_C_SOURCE=200809L)
endif()
if(UNIX)
    target_link_libraries(ecos PUBLIC m)
endif()
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(ecos PRIVATE -O3 -w)
endif()

# 4. GoogleTest v1.17.0
set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
add_subdirectory("${TP_DIR}/googletest" "${CMAKE_BINARY_DIR}/googletest")

# Strict compiler warnings for our own C++20 code
add_library(project_warnings INTERFACE)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(project_warnings INTERFACE -Wall -Wextra -Wpedantic)
endif()

# ==============================================================================
# TARGET 1: rocket_icd (Pure Interface Control Document — Zero business logic)
# ==============================================================================
add_library(rocket_icd INTERFACE)
target_include_directories(rocket_icd INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/core/icd")
target_link_libraries(rocket_icd INTERFACE eigen3_headers)

# ==============================================================================
# TARGET 2: rocket_plant (6-DoF Truth Physics & Realistic Sensor Models)
#   Strictly isolated from Flight Software (fsw).
# ==============================================================================
add_library(rocket_plant STATIC
    core/plant/atmosphere_wind.cpp
    core/plant/aerodynamics.cpp
    core/plant/propulsion_actuators.cpp
    core/plant/ground_contact.cpp
    core/plant/rigid_body_6dof.cpp
    core/plant/sensor_suite.cpp
)
target_include_directories(rocket_plant PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/core/plant")
target_link_libraries(rocket_plant PUBLIC rocket_icd PRIVATE project_warnings)

# ==============================================================================
# TARGET 3: rocket_fsw (Flight Computer / Flight Software — STRICT SIL BOUNDARY)
#   CRITICAL RULE: rocket_fsw MUST NEVER include or link rocket_plant!
# ==============================================================================
add_library(rocket_fsw STATIC
    core/fsw/navigation_eskf.cpp
    core/fsw/guidance_zemzev.cpp
    core/fsw/guidance_lcvx.cpp
    core/fsw/control_lqr.cpp
    core/fsw/fsm_fdir.cpp
    core/fsw/flight_computer.cpp
)
target_include_directories(rocket_fsw PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/core/fsw")
target_link_libraries(rocket_fsw PUBLIC rocket_icd PRIVATE ecos project_warnings)

# ==============================================================================
# TARGET 4: rocket_sil (Multi-rate SIL Harness, Telemetry Logger, Monte-Carlo)
# ==============================================================================
add_library(rocket_sil STATIC
    core/sil_harness/config_loader.cpp
    core/sil_harness/sil_runner.cpp
    core/sil_harness/monte_carlo_engine.cpp
    core/sil_harness/trade_study_engine.cpp
)
target_include_directories(rocket_sil PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/core/sil_harness")
target_link_libraries(rocket_sil PUBLIC rocket_plant rocket_fsw nlohmann_json_headers Threads::Threads PRIVATE project_warnings)

# ==============================================================================
# TARGET 5: rocket_cli (CLI for single flights, Monte-Carlo, and Live Web SIL)
# ==============================================================================
add_executable(rocket_cli core/cli/main.cpp)
target_link_libraries(rocket_cli PRIVATE rocket_sil project_warnings)

# ==============================================================================
# TARGET 6: Unit & Integration Tests (GoogleTest)
# ==============================================================================
enable_testing()
add_executable(rocket_tests
    core/tests/test_plant_physics.cpp
    core/tests/test_eskf_navigation.cpp
    core/tests/test_gnc_landing.cpp
    core/tests/test_monte_carlo.cpp
)
target_link_libraries(rocket_tests PRIVATE rocket_sil GTest::gtest_main project_warnings)
include(GoogleTest)
gtest_discover_tests(rocket_tests)
